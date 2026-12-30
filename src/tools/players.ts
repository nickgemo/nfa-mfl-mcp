import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { ResolvedTarget } from "../config.js";
import { type LeagueInfo, franchiseName, resolveFranchise } from "../mfl/league.js";
import { dig, nameMatches, num, text, toArray } from "../mfl/normalize.js";
import type { Player } from "../mfl/players.js";
import {
  type ToolContext,
  header,
  leagueArgs,
  paginate,
  pagingNote,
  readOnly,
  respond,
  safe,
  table,
  target,
  weekArg,
} from "./common.js";

const paging = {
  limit: z.number().int().min(1).max(200).default(25).describe("Max results to return (1-200, default 25)."),
  offset: z.number().int().min(0).default(0).describe("Results to skip, for paging (default 0)."),
};

/** player ID -> franchise ID, across every roster in the league. Best-effort. */
async function ownership(ctx: ToolContext, t: ResolvedTarget): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  const raw = await ctx.client.league(t, "rosters");
  for (const f of toArray<Record<string, unknown>>(dig(raw, "rosters", "franchise"))) {
    for (const p of toArray<Record<string, unknown>>(f.player)) map.set(text(p.id) ?? "", text(f.id) ?? "");
  }
  return map;
}

function splitList(v: string | undefined): string[] {
  return (v ?? "")
    .split(/[,|]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function registerPlayerTools(server: McpServer, ctx: ToolContext): void {
  server.registerTool(
    "mfl_get_players",
    {
      title: "Search MFL players",
      description: `Search MFL's player database (all NFL players, offense and IDP) by name, position, NFL team, or player ID. Returns ID, name, position, team, age, draft year/round/pick, college, and (by default) which fantasy team in your league owns each player.

Use this to find player IDs for other tools, check ages and draft capital for dynasty decisions, or answer "who owns X?".

Args:
  - name (string, optional): full or partial name, e.g. "bijan" or "St. Brown".
  - positions (string, optional): comma list, e.g. "RB,WR" or "DE,DT,LB".
  - teams (string, optional): comma list of MFL team codes, e.g. "KCC,BUF". "FA" = NFL free agent.
  - player_ids (string, optional): comma list of MFL player IDs.
  - rookies_only (boolean, optional): only players drafted in the selected season.
  - owner (string, optional): only players on this fantasy team: "mine", a franchise ID, or a team name; or "available" for unrostered players.
  - sort ('name' | 'points', default 'name'): 'points' ranks by year-to-date fantasy points under the league's scoring and adds a points column.
  - include_ownership (boolean, default true): add the fantasy owner in this league (one extra API call).
  - league, season: optional (season selects that year's player database).
  - limit (1-200, default 25), offset (default 0).
  - response_format: 'markdown' (default) or 'json'.

At least one filter is recommended; the full database has thousands of players. Combine filters instead of fetching a big list and filtering it yourself:
  - "My top rookies by points" -> { rookies_only: true, owner: "mine", sort: "points" }
  - "Best available IDP linebackers" -> { positions: "LB", owner: "available", sort: "points" }`,
      inputSchema: {
        ...leagueArgs,
        name: z.string().max(100).optional().describe("Full or partial player name."),
        positions: z.string().max(100).optional().describe('Comma list, e.g. "QB" or "DE,DT,LB".'),
        teams: z.string().max(200).optional().describe('Comma list of MFL team codes, e.g. "KCC,BUF".'),
        player_ids: z.string().max(2000).optional().describe("Comma list of MFL player IDs."),
        rookies_only: z.boolean().optional().describe("Only players drafted in the selected season."),
        owner: z.string().max(100).optional().describe('"mine", a franchise ID, a team name, or "available".'),
        sort: z.enum(["name", "points"]).default("name").describe("'points' = year-to-date fantasy points, highest first."),
        include_ownership: z.boolean().default(true).describe("Show which fantasy team owns each player."),
        ...paging,
      },
      annotations: readOnly,
    },
    safe(async (a) => {
      const t = target(ctx, a.league, a.season);
      const all = await ctx.players.byId(t.season);
      const pos = splitList(a.positions).map((p) => p.toLowerCase());
      const teams = splitList(a.teams).map((p) => p.toLowerCase());
      const ids = new Set(splitList(a.player_ids));
      let list: Player[] = [...all.values()].filter(
        (p) =>
          (!a.name || nameMatches(p.name, a.name)) &&
          (pos.length === 0 || pos.includes(p.position.toLowerCase())) &&
          (teams.length === 0 || teams.includes(p.team.toLowerCase())) &&
          (ids.size === 0 || ids.has(p.id)) &&
          (!a.rookies_only || p.draftYear === t.season),
      );

      let owners: Map<string, string> | undefined;
      let leagueName = `League ${t.leagueId}`;
      let info: LeagueInfo | undefined;
      if (a.include_ownership || a.owner) {
        try {
          [info, owners] = await Promise.all([ctx.leagues.get(t), ownership(ctx, t)]);
          leagueName = info.name;
        } catch (err) {
          // Ownership is a nice-to-have for plain searches, but an owner filter can't work without it.
          if (a.owner) throw err;
        }
      }
      if (a.owner && owners && info) {
        if (a.owner.trim().toLowerCase() === "available") {
          list = list.filter((p) => !owners!.has(p.id));
        } else {
          const f = resolveFranchise(a.owner, t, info, "mine");
          list = list.filter((p) => f === null || owners!.get(p.id) === f.id);
        }
      }

      let ytd: Map<string, number> | undefined;
      if (a.sort === "points") {
        ytd = new Map();
        try {
          const scores = await ctx.client.league(t, "playerScores", { W: "YTD", RULES: 1 });
          for (const sc of toArray<Record<string, unknown>>(dig(scores, "playerScores", "playerScore"))) {
            ytd.set(text(sc.id) ?? "", num(sc.score) ?? 0);
          }
        } catch {
          // Before week 1 there are no scores yet; everyone sorts as 0, then by name.
        }
      }
      list = list.map((p) => ({
        ...p,
        ...(owners && info ? { fantasyOwner: owners.has(p.id) ? franchiseName(info, owners.get(p.id)) : "Available" } : {}),
        ...(ytd ? { ytdPoints: ytd.get(p.id) ?? 0 } : {}),
      })) as Player[];
      type Row = Player & { fantasyOwner?: string; ytdPoints?: number };
      (list as Row[]).sort((x, y) => (ytd ? (y.ytdPoints ?? 0) - (x.ytdPoints ?? 0) : 0) || x.name.localeCompare(y.name));
      const page = paginate(list, a.limit, a.offset);

      return respond(a.response_format, { season: t.season, ...page }, () => {
        if (page.total === 0) return `No players match those filters in the ${t.season} MFL player database.`;
        const rows = (page.items as Array<Player & { fantasyOwner?: string; ytdPoints?: number }>).map((p) => [
          p.name,
          p.id,
          p.position,
          p.team,
          p.age,
          p.draftYear ? `${p.draftYear}${p.draftRound ? ` R${p.draftRound}.${p.draftPick ?? "?"}` : ""}` : "",
          p.college,
          ...(owners ? [p.fantasyOwner] : []),
          ...(ytd ? [(p.ytdPoints ?? 0).toFixed(2)] : []),
        ]);
        return [
          `# Players (${t.season})${owners ? `\n_Ownership from ${leagueName}_` : ""}\n`,
          table(["Player", "ID", "Pos", "NFL", "Age", "Drafted", "College", ...(owners ? ["Fantasy owner"] : []), ...(ytd ? ["YTD pts"] : [])], rows),
          "",
          pagingNote(page),
        ].join("\n");
      });
    }),
  );

  server.registerTool(
    "mfl_get_free_agents",
    {
      title: "Get MFL free agents",
      description: `List players available (not on any roster) in the league, sorted by year-to-date fantasy points under the league's own scoring rules. Covers offense and IDP.

Args:
  - league, season: optional.
  - position (string, optional): e.g. "LB", "S", "WR".
  - limit (1-200, default 25), offset (default 0).
  - response_format: 'markdown' (default) or 'json'.`,
      inputSchema: {
        ...leagueArgs,
        position: z.string().max(10).optional().describe('Filter to one position, e.g. "LB".'),
        ...paging,
      },
      annotations: readOnly,
    },
    safe(async (a) => {
      const t = target(ctx, a.league, a.season);
      const [info, raw, players] = await Promise.all([
        ctx.leagues.get(t),
        ctx.client.league(t, "freeAgents", { POSITION: a.position }),
        ctx.players.byId(t.season),
      ]);
      const ids = toArray<Record<string, unknown>>(dig(raw, "freeAgents", "leagueUnit", "player")).map((p) => text(p.id) ?? "");
      const ytd = new Map<string, number>();
      try {
        const scores = await ctx.client.league(t, "playerScores", {
          W: "YTD",
          STATUS: "freeagent",
          POSITION: a.position,
          RULES: 1,
        });
        for (const s of toArray<Record<string, unknown>>(dig(scores, "playerScores", "playerScore"))) {
          ytd.set(text(s.id) ?? "", num(s.score) ?? 0);
        }
      } catch {
        // Before week 1 there are no scores yet; fall back to name order.
      }
      const list = ids
        .map((id) => {
          const p = players.get(id);
          return {
            id,
            name: p?.name ?? `Unknown player #${id}`,
            position: p?.position ?? "?",
            team: p?.team ?? "",
            age: p?.age,
            ytdPoints: ytd.get(id),
          };
        })
        .sort((x, y) => (y.ytdPoints ?? -Infinity) - (x.ytdPoints ?? -Infinity) || x.name.localeCompare(y.name));
      const page = paginate(list, a.limit, a.offset);
      return respond(a.response_format, { league: info.name, season: t.season, ...page }, () =>
        [
          header(t, info.name, `Free agents${a.position ? `: ${a.position}` : ""}`),
          table(["Player", "Pos", "NFL", "Age", "YTD pts"], page.items.map((p) => [p.name, p.position, p.team, p.age, p.ytdPoints?.toFixed(2) ?? "unreported"])),
          "",
          pagingNote(page),
        ].join("\n"),
      );
    }),
  );

  server.registerTool(
    "mfl_get_injuries",
    {
      title: "Get NFL injury report for your MFL players",
      description: `Get the NFL injury report (status like Out/Doubtful/Questionable/IR, injury details, expected return) filtered to the players you care about.

Args:
  - scope ('mine' | 'league' | 'all'): 'mine' = your roster (default when a franchise is configured), 'league' = every rostered player in the league with their fantasy owner, 'all' = entire NFL report.
  - week (number, optional): report for a given week; omit for the latest.
  - league, season: optional.
  - response_format: 'markdown' (default) or 'json'.`,
      inputSchema: {
        ...leagueArgs,
        scope: z.enum(["mine", "league", "all"]).optional().describe("'mine' (default if configured), 'league', or 'all'."),
        week: weekArg,
      },
      annotations: readOnly,
    },
    safe(async (a) => {
      const t = target(ctx, a.league, a.season);
      const scope = a.scope ?? (t.franchiseId ? "mine" : "league");
      if (scope === "mine" && !t.franchiseId) {
        return {
          isError: true,
          content: [{ type: "text", text: `Error: no franchiseId is configured for "${t.alias}". Use scope="league" or add franchiseId to the config.` }],
        };
      }
      const [raw, players] = await Promise.all([
        ctx.client.global(t.season, "injuries", { W: a.week }),
        ctx.players.byId(t.season),
      ]);
      let owners: Map<string, string> | undefined;
      let leagueName = "NFL";
      let info: Awaited<ReturnType<typeof ctx.leagues.get>> | undefined;
      if (scope !== "all") {
        [info, owners] = await Promise.all([ctx.leagues.get(t), ownership(ctx, t)]);
        leagueName = info.name;
      }
      const rows = toArray<Record<string, unknown>>(dig(raw, "injuries", "injury"))
        .map((i) => {
          const id = text(i.id) ?? "";
          const p = players.get(id);
          const ownerId = owners?.get(id);
          return {
            id,
            name: p?.name ?? `Unknown player #${id}`,
            position: p?.position ?? "?",
            team: p?.team ?? "",
            status: text(i.status) ?? "",
            details: text(i.details) ?? "",
            expectedReturn: text(i.exp_return) ?? "",
            fantasyOwnerId: ownerId ?? null,
            fantasyOwner: info && ownerId ? franchiseName(info, ownerId) : null,
          };
        })
        .filter((r) => (scope === "all" ? true : scope === "league" ? Boolean(r.fantasyOwnerId) : r.fantasyOwnerId === t.franchiseId))
        .sort((x, y) => (x.fantasyOwner ?? "").localeCompare(y.fantasyOwner ?? "") || x.name.localeCompare(y.name));
      return respond(a.response_format, { scope, season: t.season, week: a.week ?? null, count: rows.length, injuries: rows }, () => {
        if (rows.length === 0) return `No injuries listed for scope "${scope}"${a.week ? ` in week ${a.week}` : ""}.`;
        const cols = ["Player", "Pos", "NFL", "Status", "Details", "Exp. return", ...(scope === "league" ? ["Fantasy owner"] : [])];
        return [
          `# Injury report (${scope === "mine" ? "your roster" : scope === "league" ? "all rostered players" : "entire NFL"})`,
          `_${leagueName} · ${t.season}${a.week ? ` · week ${a.week}` : ""}_\n`,
          table(cols, rows.map((r) => [r.name, r.position, r.team, r.status, r.details, r.expectedReturn, ...(scope === "league" ? [r.fantasyOwner] : [])])),
        ].join("\n");
      });
    }),
  );

  server.registerTool(
    "mfl_get_player_scores",
    {
      title: "Get MFL fantasy points for players",
      description: `Get fantasy points under the league's scoring rules for a week, year-to-date total, or season average. Filter to a franchise's roster, specific players, or a position.

Args:
  - period ('week' | 'ytd' | 'avg'): default 'ytd'. With 'week', pass week.
  - week (number, optional): used when period='week'. Omit for the current week.
  - franchise (string, optional): "mine", a franchise ID, or a team name to score only that roster.
  - player_ids (string, optional): comma list of MFL player IDs (use mfl_get_players to find IDs).
  - position (string, optional): e.g. "LB".
  - league, season: optional.
  - limit (1-200, default 25), offset (default 0).
  - response_format: 'markdown' (default) or 'json'.`,
      inputSchema: {
        ...leagueArgs,
        period: z.enum(["week", "ytd", "avg"]).default("ytd").describe("'week', 'ytd' (default), or 'avg'."),
        week: weekArg,
        franchise: z.string().max(100).optional().describe('"mine", a franchise ID, or a team name.'),
        player_ids: z.string().max(2000).optional().describe("Comma list of MFL player IDs."),
        position: z.string().max(10).optional().describe('One position, e.g. "RB".'),
        ...paging,
      },
      annotations: readOnly,
    },
    safe(async (a) => {
      const t = target(ctx, a.league, a.season);
      const info = await ctx.leagues.get(t);
      let ids = splitList(a.player_ids);
      let scopeLabel = a.position ? a.position : "all players";
      if (a.franchise) {
        const fr = resolveFranchise(a.franchise, t, info, "mine");
        if (fr) {
          const raw = await ctx.client.league(t, "rosters", { FRANCHISE: fr.id });
          const rosterIds = toArray<Record<string, unknown>>(dig(raw, "rosters", "franchise"))
            .filter((f) => text(f.id) === fr.id)
            .flatMap((f) => toArray<Record<string, unknown>>(f.player))
            .map((p) => text(p.id) ?? "");
          ids = ids.length ? ids.filter((i) => rosterIds.includes(i)) : rosterIds;
          if (!ids.length) return respond(a.response_format, {league:info.name, scope:fr.name, items:[]}, () => header(t,info.name,fr.name)+"No matching rostered players.");
          scopeLabel = fr.name;
        }
      }
      const W = a.period === "ytd" ? "YTD" : a.period === "avg" ? "AVG" : a.week;
      const [raw, players] = await Promise.all([
        ctx.client.league(t, "playerScores", {
          W,
          PLAYERS: ids.length ? ids.join(",") : undefined,
          POSITION: a.position,
          RULES: 1,
        }),
        ctx.players.byId(t.season),
      ]);
      const list = toArray<Record<string, unknown>>(dig(raw, "playerScores", "playerScore"))
        .filter((s) => !ids.length || ids.includes(text(s.id) ?? ""))
        .map((s) => {
          const id = text(s.id) ?? "";
          const p = players.get(id);
          return {
            id,
            name: p?.name ?? `Unknown player #${id}`,
            position: p?.position ?? "?",
            team: p?.team ?? "",
            week: text(s.week) ?? null,
            score: num(s.score) ?? 0,
          };
        })
        .sort((x, y) => y.score - x.score);
      const page = paginate(list, a.limit, a.offset);
      const periodLabel = a.period === "week" ? `week ${a.week ?? "(current)"}` : a.period === "avg" ? "season average" : "year to date";
      return respond(a.response_format, { league: info.name, season: t.season, period: periodLabel, scope: scopeLabel, ...page }, () =>
        [
          header(t, info.name, `Fantasy points: ${scopeLabel}, ${periodLabel}`),
          table(["Player", "Pos", "NFL", "Points"], page.items.map((p) => [p.name, p.position, p.team, p.score.toFixed(2)])),
          "",
          pagingNote(page),
        ].join("\n"),
      );
    }),
  );
}
