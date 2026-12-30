import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { type LeagueInfo, franchiseName, resolveFranchise } from "../mfl/league.js";
import { dig, num, text, toArray } from "../mfl/normalize.js";
import type { Player } from "../mfl/players.js";
import { type ToolContext, header, leagueArgs, readOnly, respond, safe, table, target, weekArg } from "./common.js";

/** Position order that reads naturally for offense + IDP rosters. */
const POSITION_ORDER = ["QB", "RB", "WR", "TE", "PK", "K", "PN", "Def", "DT", "DE", "DL", "LB", "CB", "S", "DB", "Off", "ST", "Coach"];
const posRank = (p: string) => {
  const i = POSITION_ORDER.indexOf(p);
  return i === -1 ? POSITION_ORDER.length : i;
};

const STATUS_LABEL: Record<string, string> = {
  ROSTER: "Active",
  TAXI_SQUAD: "Taxi",
  INJURED_RESERVE: "IR",
};

export interface RosterPlayer {
  id: string;
  name: string;
  position: string;
  team: string;
  age?: number;
  rosterStatus: string;
  salary?: number;
  contractYear?: string;
  contractInfo?: string;
  contractStatus?: string;
  drafted?: string;
}

export interface FranchiseRoster {
  franchiseId: string;
  team: string;
  isYours: boolean;
  counts: Record<string, number>;
  players: RosterPlayer[];
}

export function buildRosters(
  raw: Record<string, unknown>,
  info: LeagueInfo,
  players: Map<string, Player>,
  yourId: string | undefined,
): FranchiseRoster[] {
  return toArray<Record<string, unknown>>(dig(raw, "rosters", "franchise")).map((f) => {
    const fid = text(f.id) ?? "";
    const list: RosterPlayer[] = toArray<Record<string, unknown>>(f.player).map((p) => {
      const id = text(p.id) ?? "";
      const meta = players.get(id);
      return {
        id,
        name: meta?.name ?? `Unknown player #${id}`,
        position: meta?.position ?? "?",
        team: meta?.team ?? "",
        age: meta?.age,
        rosterStatus: STATUS_LABEL[text(p.status) ?? ""] ?? text(p.status) ?? "Active",
        salary: num(p.salary),
        contractYear: text(p.contractYear)?.trim(),
        contractInfo: text(p.contractInfo),
        contractStatus: text(p.contractStatus),
        drafted: text(p.drafted),
      };
    });
    list.sort((a, b) => posRank(a.position) - posRank(b.position) || a.name.localeCompare(b.name));
    const counts: Record<string, number> = {};
    for (const p of list) counts[p.rosterStatus] = (counts[p.rosterStatus] ?? 0) + 1;
    return { franchiseId: fid, team: franchiseName(info, fid), isYours: fid === yourId, counts, players: list };
  });
}

export function registerRosterTools(server: McpServer, ctx: ToolContext): void {
  server.registerTool(
    "mfl_get_roster",
    {
      title: "Get MFL roster(s)",
      description: `Get the players on a franchise's roster (or every roster in the league), with player name, position (offense and IDP), NFL team, age, roster status (Active, Taxi, IR), and salary/contract fields when the league uses them.

Defaults to YOUR franchise when one is configured. Use franchise="all" to see every team (useful for "who owns X", trade targets, or league-wide positional depth).

Args:
  - league, season: optional. Use season to see a previous season's final rosters.
  - franchise (string, optional): "mine" (when configured), "all", a franchise ID like "0007", or a team/owner name.
  - week (number, optional): roster as of a specific week.
  - position (string, optional): only show this position, e.g. "QB", "LB", "S".
  - status (string, optional): 'active' | 'taxi' | 'ir' to filter roster status.
  - response_format: 'markdown' (default) or 'json'.

Examples:
  - "Show my roster" -> {}
  - "Who has the most linebackers?" -> { franchise: "all", position: "LB" }
  - "What did my taxi squad look like last year?" -> { season: 2025, status: "taxi" }`,
      inputSchema: {
        ...leagueArgs,
        franchise: z.string().max(100).optional().describe('"mine" (when configured), "all", a franchise ID, or a team/owner name.'),
        week: weekArg,
        position: z.string().max(10).optional().describe('Filter to one position, e.g. "RB" or "LB".'),
        status: z.enum(["active", "taxi", "ir"]).optional().describe("Filter by roster status."),
      },
      annotations: readOnly,
    },
    safe(async ({ league, season, franchise, week, position, status, response_format }) => {
      const t = target(ctx, league, season);
      const info = await ctx.leagues.get(t);
      const fr = resolveFranchise(franchise, t, info, "mine");
      const [raw, players] = await Promise.all([
        ctx.client.league(t, "rosters", { FRANCHISE: fr?.id, W: week }),
        ctx.players.byId(t.season),
      ]);
      let rosters = buildRosters(raw, info, players, t.franchiseId);
      if (fr) rosters = rosters.filter((r) => r.franchiseId === fr.id);
      const statusLabel = status ? { active: "Active", taxi: "Taxi", ir: "IR" }[status] : undefined;
      if (position || statusLabel) {
        rosters = rosters.map((r) => ({
          ...r,
          players: r.players.filter(
            (p) =>
              (!position || (position.toUpperCase() === "DL" ? ["DT","DE","DL"] : position.toUpperCase() === "DB" ? ["CB","S","DB"] : [position.toUpperCase()]).includes(p.position.toUpperCase())) &&
              (!statusLabel || p.rosterStatus === statusLabel),
          ),
        }));
      }

      const data = { league: info.name, leagueId: t.leagueId, season: t.season, week: week ?? null, rosters };
      return respond(response_format, data, () => {
        const parts = [header(t, info.name, fr ? `Roster: ${fr.name}` : "All rosters")];
        const showMoney = info.usesSalaries || info.usesContractYear;
        for (const r of rosters) {
          if (!fr) parts.push(`## ${r.team}${r.isYours ? " ⭐" : ""} (${r.franchiseId})`);
          parts.push(
            `_${Object.entries(r.counts).map(([k, v]) => `${k}: ${v}`).join(" · ")}${position || statusLabel ? ` · showing ${r.players.length} after filters` : ""}_\n`,
          );
          const headers = ["ID", "Player", "Pos", "NFL", "Age", "Status", ...(showMoney ? ["Salary", "Contract"] : [])];
          parts.push(
            table(
              headers,
              r.players.map((p) => [
                p.id,
                p.name,
                p.position,
                p.team,
                p.age,
                p.rosterStatus,
                ...(showMoney ? [p.salary, [p.contractYear, p.contractInfo].filter(Boolean).join(" ")] : []),
              ]),
            ),
          );
          parts.push("");
        }
        return parts.join("\n");
      });
    }),
  );

  server.registerTool(
    "mfl_get_future_draft_picks",
    {
      title: "Get MFL future draft picks",
      description: `Get the future rookie draft picks each franchise owns (year, round, and whose original pick it is). Essential for dynasty trade analysis.

Args:
  - league, season: optional.
  - franchise (string, optional): "mine" (when configured), "all", a franchise ID, or a team name.
  - response_format: 'markdown' (default) or 'json'.`,
      inputSchema: {
        ...leagueArgs,
        franchise: z.string().max(100).optional().describe('"mine" (when configured), "all", a franchise ID, or a team name.'),
      },
      annotations: readOnly,
    },
    safe(async ({ league, season, franchise, response_format }) => {
      const t = target(ctx, league, season);
      const info = await ctx.leagues.get(t);
      const fr = resolveFranchise(franchise, t, info, "mine");
      const raw = await ctx.client.league(t, "futureDraftPicks");
      let owners = toArray<Record<string, unknown>>(dig(raw, "futureDraftPicks", "franchise")).map((f) => {
        const id = text(f.id) ?? "";
        const picks = toArray<Record<string, unknown>>(f.futureDraftPick)
          .map((p) => {
            const orig = text(p.originalPickFor) ?? id;
            return {
              year: num(p.year) ?? 0,
              round: num(p.round) ?? 0,
              originalOwnerId: orig,
              originalOwner: franchiseName(info, orig),
              isOwnPick: orig === id,
            };
          })
          .sort((a, b) => a.year - b.year || a.round - b.round);
        return { franchiseId: id, team: franchiseName(info, id), picks };
      });
      if (fr) owners = owners.filter((o) => o.franchiseId === fr.id);
      return respond(response_format, { league: info.name, season: t.season, franchises: owners }, () => {
        const parts = [header(t, info.name, "Future draft picks")];
        for (const o of owners) {
          parts.push(`## ${o.team}${o.franchiseId === t.franchiseId ? " ⭐" : ""} (${o.picks.length} picks)`);
          parts.push(
            o.picks.length
              ? o.picks.map((p) => `- ${p.year} round ${p.round}${p.isOwnPick ? "" : ` (from ${p.originalOwner})`}`).join("\n")
              : "_No future picks._",
          );
        }
        return parts.join("\n");
      });
    }),
  );
}
