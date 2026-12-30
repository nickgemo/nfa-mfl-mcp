import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { describeConfig } from "../config.js";
import { divisionName, franchiseName, resolveFranchise } from "../mfl/league.js";
import { dig, num, text, toArray } from "../mfl/normalize.js";
import { type ToolContext, header, leagueArgs, readOnly, respond, safe, table, target, weekArg } from "./common.js";

export function registerLeagueTools(server: McpServer, ctx: ToolContext): void {
  server.registerTool(
    "mfl_list_leagues",
    {
      title: "List configured MFL leagues",
      description: `List the MFL leagues and seasons this server is configured for: alias, league ID, your franchise ID, which seasons have an API key, and which league is the default.

Call this first when the user mentions a league by nickname, asks about "last season", or when another tool reports an unknown league or missing API key. Never returns API keys.

Args:
  - response_format ('markdown' | 'json'): default 'markdown'.`,
      inputSchema: { response_format: leagueArgs.response_format },
      annotations: { ...readOnly, openWorldHint: false },
    },
    safe(async ({ response_format }) => {
      const leagues = describeConfig(ctx.cfg);
      const data = { configSources: ctx.cfg.sources, leagues };
      return respond(response_format, data, () => {
        if (leagues.length === 0) {
          return "No leagues are configured. The user should run `node dist/index.js setup`. Public leagues can still be queried by passing a numeric league ID.";
        }
        const rows = leagues.flatMap((l) =>
          (l.seasons as Array<Record<string, unknown>>).map((s) => [
            `${l.alias}${l.isDefault ? " (default)" : ""}`,
            (l.name as string) ?? "",
            s.season as number,
            s.leagueId as string,
            (s.franchiseId as string) ?? "not set",
            s.hasApiKey ? "yes" : "no",
          ]),
        );
        return `# Configured MFL leagues\n\n${table(["Alias", "Name", "Season", "League ID", "Your franchise", "API key"], rows)}\n\nPass \`league\` (alias or ID) and \`season\` to any tool to switch.`;
      });
    }),
  );

  server.registerTool(
    "mfl_get_league",
    {
      title: "Get MFL league settings and teams",
      description: `Get a league's name, every franchise (ID, team name, owner, division), roster size, taxi squad and IR slots, starting lineup requirements, and season weeks.

Use this to map franchise IDs to team names, or to answer questions about league rules and lineup requirements.

Args:
  - league (string, optional): alias, name, or numeric league ID. Default league if omitted.
  - season (number, optional): e.g. 2025.
  - response_format: 'markdown' (default) or 'json'.`,
      inputSchema: leagueArgs,
      annotations: readOnly,
    },
    safe(async ({ league, season, response_format }) => {
      const t = target(ctx, league, season);
      const info = await ctx.leagues.get(t);
      const { raw: _raw, ...data } = info;
      return respond(response_format, { ...data, yourFranchiseId: t.franchiseId ?? null }, () => {
        const teams = table(
          ["ID", "Team", "Owner", "Division"],
          info.franchises.map((f) => [f.id + (f.id === t.franchiseId ? " ⭐" : ""), f.name, f.ownerName, divisionName(info, f.division)]),
        );
        const starters = info.starters
          ? `**Starters (${info.starters.count ?? "?"}):** ${info.starters.positions.map((p) => `${p.name} ${p.limit}`).join(", ")}`
          : "";
        return [
          header(t, info.name, "League overview"),
          `**Roster size:** ${info.rosterSize ?? "?"} · **Taxi squad:** ${info.taxiSquad ?? 0} · **IR:** ${info.injuredReserve ?? 0}`,
          `**Weeks:** ${info.startWeek ?? "?"}-${info.endWeek ?? "?"} (regular season ends week ${info.lastRegularSeasonWeek ?? "?"})`,
          `**Salaries:** ${info.usesSalaries ? "yes" : "no"} · **Contracts:** ${info.usesContractYear ? "yes" : "no"}`,
          starters,
          "",
          "## Teams",
          teams,
          t.franchiseId ? "\n⭐ = your franchise" : "",
        ].join("\n");
      });
    }),
  );

  server.registerTool(
    "mfl_get_standings",
    {
      title: "Get MFL league standings",
      description: `Get league standings: head-to-head record, points for, points against, division, division record, streak, and any extra columns the league tracks (all-play, power rating).

In leagues with divisions, the markdown output has one table per division (ranked within the division) followed by the overall table, so questions like "standings for each division" need only this tool.

Args:
  - league, season: optional; see mfl_list_leagues.
  - response_format: 'markdown' (default) or 'json'.`,
      inputSchema: leagueArgs,
      annotations: readOnly,
    },
    safe(async ({ league, season, response_format }) => {
      const t = target(ctx, league, season);
      const info = await ctx.leagues.get(t);
      const raw = await ctx.client.league(t, "leagueStandings");
      const rows = toArray<Record<string, unknown>>(dig(raw, "leagueStandings", "franchise")).map((f) => {
        const id = text(f.id) ?? "";
        const w = num(f.h2hw) ?? 0;
        const l = num(f.h2hl) ?? 0;
        const tie = num(f.h2ht) ?? 0;
        const extras: Record<string, string> = {};
        for (const [k, v] of Object.entries(f)) {
          if (!["id", "h2hw", "h2hl", "h2ht", "pf", "pa"].includes(k) && text(v) !== undefined) extras[k] = text(v)!;
        }
        const divId = info.franchises.find((x) => x.id === id)?.division;
        return { franchiseId: id, team: franchiseName(info, id), division: divisionName(info, divId) ?? null, wins: w, losses: l, ties: tie, pointsFor: num(f.pf) ?? 0, pointsAgainst: num(f.pa) ?? 0, extras };
      });
      // Keep MFL's order (it applies the league's tiebreakers) as the rank.
      const ranked = rows.map((r, i) => ({ rank: i + 1, ...r }));
      const hasDivisions = info.divisions.length > 0;
      const standingsTable = (list: typeof ranked, withDivision: boolean) =>
        table(
          ["#", "Team", ...(withDivision ? ["Division"] : []), "W-L-T", ...(hasDivisions ? ["Div W-L-T"] : []), "PF", "PA", "Streak"],
          list.map((r, i) => [
            i + 1,
            r.team + (r.franchiseId === t.franchiseId ? " ⭐" : ""),
            ...(withDivision ? [r.division ?? ""] : []),
            `${r.wins}-${r.losses}-${r.ties}`,
            ...(hasDivisions ? [r.extras.divwlt ?? ""] : []),
            r.pointsFor.toFixed(2),
            r.pointsAgainst.toFixed(2),
            r.extras.strk ?? "",
          ]),
        );
      return respond(response_format, { league: info.name, season: t.season, divisions: info.divisions, standings: ranked }, () => {
        const out = [header(t, info.name, "Standings")];
        if (hasDivisions) {
          for (const d of info.divisions) {
            const members = ranked.filter((r) => r.division === d.name);
            if (members.length) out.push(`## ${d.name}`, standingsTable(members, false), "");
          }
          out.push("## Overall", standingsTable(ranked, true));
        } else {
          out.push(standingsTable(ranked, false));
        }
        if (t.franchiseId) out.push("\n⭐ = your franchise");
        return out.join("\n");
      });
    }),
  );

  server.registerTool(
    "mfl_get_schedule",
    {
      title: "Get MFL league schedule and results",
      description: `Get fantasy matchups by week, with scores and results for completed weeks.

Args:
  - league, season: optional.
  - week (number, optional): a single week. Omit for the full season.
  - franchise (string, optional): "mine", a franchise ID, or a team name to show only that team's games. Default: all teams.
  - response_format: 'markdown' (default) or 'json'.`,
      inputSchema: {
        ...leagueArgs,
        week: weekArg,
        franchise: z.string().max(100).optional().describe('"mine", a franchise ID like "0007", or a team name. Omit for all teams.'),
      },
      annotations: readOnly,
    },
    safe(async ({ league, season, week, franchise, response_format }) => {
      const t = target(ctx, league, season);
      const info = await ctx.leagues.get(t);
      const fr = resolveFranchise(franchise, t, info, "all");
      const raw = await ctx.client.league(t, "schedule", { W: week, F: fr?.id });
      const weeks = toArray<Record<string, unknown>>(dig(raw, "schedule", "weeklySchedule")).map((w) => ({
        week: num(w.week),
        matchups: toArray<Record<string, unknown>>(w.matchup).map((m) =>
          toArray<Record<string, unknown>>(m.franchise).map((f) => ({
            franchiseId: text(f.id) ?? "",
            team: franchiseName(info, text(f.id)),
            isHome: text(f.isHome) === "1",
            score: num(f.score),
            result: text(f.result),
            spread: num(f.spread),
          })),
        ),
      }));
      return respond(response_format, { league: info.name, season: t.season, franchise: fr?.name ?? "all", weeks }, () => {
        const parts = [header(t, info.name, `Schedule${fr ? ` for ${fr.name}` : ""}`)];
        for (const w of weeks) {
          parts.push(`## Week ${w.week}`);
          for (const m of w.matchups) {
            const [a, b] = m;
            const side = (x?: (typeof m)[number]) =>
              x ? `${x.team}${x.score !== undefined ? ` ${x.score.toFixed(2)}` : ""}${x.result ? ` (${x.result})` : ""}` : "BYE";
            parts.push(`- ${side(a)} vs ${side(b)}`);
          }
        }
        return parts.join("\n");
      });
    }),
  );
}
