import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { MflError } from "../mfl/client.js";
import { type LeagueInfo, franchiseName, resolveFranchise } from "../mfl/league.js";
import { dig, isoFromUnix, num, text, toArray } from "../mfl/normalize.js";
import { type Player, playerLabel } from "../mfl/players.js";
import { type ToolContext, header, leagueArgs, readOnly, respond, safe, table, target, weekArg } from "./common.js";

const TRANSACTION_TYPES = ["TRADE", "FREE_AGENT", "WAIVER", "BBID_WAIVER", "IR", "TAXI", "AUCTION_WON", "DRAFT", "ALL"] as const;

/** Turn an MFL asset token into readable text: player IDs, future picks (FP_), current-draft picks (DP_). */
function asset(token: string, players: Map<string, Player>, info: LeagueInfo): string {
  if (/^\d+$/.test(token)) return playerLabel(players.get(token), token);
  const fp = /^FP_(\w+)_(\d{4})_(\d+)$/.exec(token);
  if (fp) return `${fp[2]} round ${fp[3]} pick (originally ${franchiseName(info, fp[1])})`;
  const dp = /^DP_(\d+)_(\d+)$/.exec(token);
  if (dp) return `current draft pick ${Number(dp[1]) + 1}.${String(Number(dp[2]) + 1).padStart(2, "0")}`;
  const bb = /^BB_(.+)$/.exec(token);
  if (bb) return `$${bb[1]} blind-bid dollars`;
  return token;
}

function assets(list: string | undefined, players: Map<string, Player>, info: LeagueInfo): string[] {
  return (list ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((tok) => asset(tok, players, info));
}

export function describeTransaction(tx: Record<string, unknown>, players: Map<string, Player>, info: LeagueInfo) {
  const type = text(tx.type) ?? "UNKNOWN";
  const fid = text(tx.franchise) ?? text(tx.franchise1) ?? "";
  const team = franchiseName(info, fid);
  const body = text(tx.transaction) ?? "";
  const [left = "", right = ""] = body.split("|");
  let summary: string;
  let added: string[] = [];
  let dropped: string[] = [];

  switch (type) {
    case "TRADE": {
      const other = franchiseName(info, text(tx.franchise2));
      const gave1 = assets(text(tx.franchise1_gave_up), players, info);
      const gave2 = assets(text(tx.franchise2_gave_up), players, info);
      summary = `${team} traded ${gave1.join(", ") || "nothing"} to ${other} for ${gave2.join(", ") || "nothing"}`;
      break;
    }
    case "BBID_WAIVER": {
      const [pid, bid] = left.split(",");
      added = pid ? [asset(pid, players, info)] : [];
      dropped = assets(right, players, info);
      summary = `${team} won ${added.join(", ")}${bid ? ` for $${bid}` : ""}${dropped.length ? `, dropped ${dropped.join(", ")}` : ""}`;
      break;
    }
    case "FREE_AGENT":
    case "WAIVER": {
      added = assets(left, players, info);
      dropped = assets(right, players, info);
      const bits = [added.length ? `added ${added.join(", ")}` : "", dropped.length ? `dropped ${dropped.join(", ")}` : ""].filter(Boolean);
      summary = `${team} ${bits.join(" and ") || "made a roster move"}${type === "WAIVER" ? " (waiver)" : ""}`;
      break;
    }
    case "IR":
    case "TAXI": {
      const activated = assets(left, players, info);
      const deactivated = assets(right, players, info);
      const slot = type === "IR" ? "IR" : "the taxi squad";
      const bits = [
        activated.length ? `activated ${activated.join(", ")} from ${slot}` : "",
        deactivated.length ? `moved ${deactivated.join(", ")} to ${slot}` : "",
      ].filter(Boolean);
      summary = `${team} ${bits.join(" and ") || `changed ${slot}`}`;
      break;
    }
    default: {
      const readable = body
        .split(/([,|])/)
        .map((tok) => (/^(\d+|FP_.+|DP_.+)$/.test(tok) ? asset(tok, players, info) : tok))
        .join("");
      summary = `${team}: ${type}${readable ? ` ${readable}` : ""}`;
    }
  }
  return {
    timestamp: isoFromUnix(tx.timestamp) ?? null,
    type,
    franchiseId: fid,
    team,
    summary,
    added,
    dropped,
    comments: text(tx.comments) ?? null,
  };
}

export function registerActivityTools(server: McpServer, ctx: ToolContext): void {
  server.registerTool(
    "mfl_get_transactions",
    {
      title: "Get MFL league transactions",
      description: `Get recent league transactions (trades, free-agent adds/drops, waiver and blind-bid claims, IR and taxi moves) in plain English, with player names and decoded draft picks.

Args:
  - type (optional): TRADE, FREE_AGENT, WAIVER, BBID_WAIVER, IR, TAXI, AUCTION_WON, DRAFT, or ALL (default).
  - franchise (string, optional): "mine", a franchise ID, or a team name.
  - days (number, optional): only the last N days.
  - count (number, default 50): max transactions (1-500).
  - league, season: optional.
  - response_format: 'markdown' (default) or 'json'.

Examples:
  - "Any trades this week?" -> { type: "TRADE", days: 7 }
  - "What has Team X added lately?" -> { franchise: "Team X", type: "FREE_AGENT", days: 14 }`,
      inputSchema: {
        ...leagueArgs,
        type: z.enum(TRANSACTION_TYPES).default("ALL").describe("Transaction type filter (default ALL)."),
        franchise: z.string().max(100).optional().describe('"mine", a franchise ID, or a team name.'),
        days: z.number().int().min(1).max(400).optional().describe("Only the last N days."),
        count: z.number().int().min(1).max(500).default(50).describe("Max transactions (default 50)."),
      },
      annotations: readOnly,
    },
    safe(async (a) => {
      const t = target(ctx, a.league, a.season);
      const info = await ctx.leagues.get(t);
      const fr = resolveFranchise(a.franchise, t, info, "all");
      const [raw, players] = await Promise.all([
        ctx.client.league(t, "transactions", {
          TRANS_TYPE: a.type === "ALL" ? undefined : a.type,
          FRANCHISE: fr?.id,
          DAYS: a.days,
          COUNT: a.count,
        }),
        ctx.players.byId(t.season),
      ]);
      const txs = toArray<Record<string, unknown>>(dig(raw, "transactions", "transaction"))
        .filter((tx) => (a.type === "ALL" || text(tx.type) === a.type)
          && (!fr || [tx.franchise,tx.franchise1,tx.franchise2].includes(fr.id)))
        .map((tx) => describeTransaction(tx, players, info))
        .slice(0, a.count);
      return respond(a.response_format, { league: info.name, season: t.season, count: txs.length, transactions: txs }, () => {
        if (txs.length === 0) return `${header(t, info.name, "Transactions")}\nNo matching transactions.`;
        return [
          header(t, info.name, `Transactions${fr ? `: ${fr.name}` : ""}${a.type !== "ALL" ? ` (${a.type})` : ""}`),
          ...txs.map((x) => `- **${x.timestamp ? x.timestamp.slice(0, 10) : "?"}** ${x.summary}${x.comments ? ` _"${x.comments}"_` : ""}`),
        ].join("\n");
      });
    }),
  );

  server.registerTool(
    "mfl_get_draft_results",
    {
      title: "Get MFL draft results",
      description: `Get the league's draft results for a season (rookie/startup draft): round, pick, the team that picked, and the player selected. Unmade picks show as "on the clock / pending".

Args:
  - league, season: optional. Use season to look at a past draft.
  - franchise (string, optional): "mine", a franchise ID, or a team name.
  - response_format: 'markdown' (default) or 'json'.`,
      inputSchema: {
        ...leagueArgs,
        franchise: z.string().max(100).optional().describe('"mine", a franchise ID, or a team name.'),
      },
      annotations: readOnly,
    },
    safe(async (a) => {
      const t = target(ctx, a.league, a.season);
      const info = await ctx.leagues.get(t);
      const fr = resolveFranchise(a.franchise, t, info, "all");
      const [raw, players] = await Promise.all([ctx.client.league(t, "draftResults"), ctx.players.byId(t.season)]);
      const units = toArray<Record<string, unknown>>(dig(raw, "draftResults", "draftUnit")).map((u) => ({
        unit: text(u.unit) ?? "LEAGUE",
        draftType: text(u.draftType) ?? null,
        picks: toArray<Record<string, unknown>>(u.draftPick)
          .map((p) => {
            const pid = text(p.player) ?? "";
            const fid = text(p.franchise) ?? "";
            const pl = pid ? players.get(pid) : undefined;
            return {
              round: num(p.round) ?? 0,
              pick: num(p.pick) ?? 0,
              franchiseId: fid,
              team: franchiseName(info, fid),
              playerId: pid || null,
              player: pid ? (pl?.name ?? `Unknown player #${pid}`) : null,
              position: pl?.position ?? null,
              nflTeam: pl?.team ?? null,
              timestamp: isoFromUnix(p.timestamp) ?? null,
            };
          })
          .filter((p) => !fr || p.franchiseId === fr.id),
      }));
      return respond(a.response_format, { league: info.name, season: t.season, units }, () => {
        const parts = [header(t, info.name, `${t.season} draft results${fr ? `: ${fr.name}` : ""}`)];
        for (const u of units) {
          if (units.length > 1) parts.push(`## ${u.unit}`);
          parts.push(
            table(
              ["Pick", "Team", "Player", "Pos", "NFL"],
              u.picks.map((p) => [`${p.round}.${String(p.pick).padStart(2, "0")}`, p.team, p.player ?? "_pending_", p.position, p.nflTeam]),
            ),
          );
        }
        if (units.length === 0) parts.push("No draft found for this season.");
        return parts.join("\n");
      });
    }),
  );

  server.registerTool(
    "mfl_get_live_scoring",
    {
      title: "Get MFL live scoring",
      description: `Get live (or final) fantasy scores for every matchup in a week, including players yet to play and game time remaining.

Args:
  - week (number, optional): omit for the current week.
  - league, season: optional.
  - response_format: 'markdown' (default) or 'json'.`,
      inputSchema: { ...leagueArgs, week: weekArg },
      annotations: readOnly,
    },
    safe(async (a) => {
      const t = target(ctx, a.league, a.season);
      const info = await ctx.leagues.get(t);
      const raw = await ctx.client.league(t, "liveScoring", { W: a.week });
      const ls = dig(raw, "liveScoring") as Record<string, unknown> | undefined;
      const toSide = (f: Record<string, unknown>) => ({
        franchiseId: text(f.id) ?? "",
        team: franchiseName(info, text(f.id)),
        score: num(f.score) ?? 0,
        playersYetToPlay: num(f.playersYetToPlay) ?? null,
        playersCurrentlyPlaying: num(f.playersCurrentlyPlaying) ?? null,
        gameSecondsRemaining: num(f.gameSecondsRemaining) ?? null,
      });
      const matchups = toArray<Record<string, unknown>>(ls?.matchup).map((m) => toArray<Record<string, unknown>>(m.franchise).map(toSide));
      return respond(a.response_format, { league: info.name, season: t.season, week: num(ls?.week) ?? a.week ?? null, matchups }, () => {
        const wk = num(ls?.week) ?? a.week;
        return [
          header(t, info.name, `Live scoring${wk ? `, week ${wk}` : ""}`),
          table(
            ["Home/Away", "Score", "Yet to play", "Opponent", "Score", "Yet to play"],
            matchups.map(([x, y]) => [
              x ? x.team + (x.franchiseId === t.franchiseId ? " ⭐" : "") : "",
              x?.score.toFixed(2),
              x?.playersYetToPlay,
              y ? y.team + (y.franchiseId === t.franchiseId ? " ⭐" : "") : "",
              y?.score.toFixed(2),
              y?.playersYetToPlay,
            ]),
          ),
        ].join("\n");
      });
    }),
  );

  server.registerTool(
    "mfl_export",
    {
      title: "Call any MFL export request (advanced)",
      description: `Read-only escape hatch: call any MyFantasyLeague *export* request TYPE and get the raw JSON. Use this only when no dedicated mfl_ tool covers the need, for example: projectedScores, tradeBait, pendingTrades, salaries, accounting, playoffBrackets, weeklyResults, topAdds, topDrops, adp, aav, nflSchedule, playerProfile, messageBoard, rules.

The league ID and API key are added automatically. Parameter names are CASE SENSITIVE and must match MFL's docs (e.g. W, P, FRANCHISE, POSITION). This tool cannot change anything in MFL.

Args:
  - type (string): MFL export TYPE, e.g. "projectedScores".
  - params (object, optional): extra query parameters, e.g. { "W": "5" }.
  - league_scoped (boolean, default true): false for site-wide types like adp, nflSchedule, playerProfile.
  - league, season: optional.`,
      inputSchema: {
        league: leagueArgs.league,
        season: leagueArgs.season,
        type: z.string().regex(/^[A-Za-z]+$/, "type must be letters only, e.g. projectedScores").describe("MFL export TYPE."),
        params: z.record(z.string(), z.string().max(500)).optional().describe('Extra MFL parameters, e.g. { "W": "5" }.'),
        league_scoped: z.boolean().default(true).describe("false for site-wide types (adp, nflSchedule, playerProfile...)."),
      },
      annotations: readOnly,
    },
    safe(async (a) => {
      if (/^(login|import)$/i.test(a.type)) throw new MflError(`TYPE=${a.type} is not allowed; this server is read-only.`);
      const reserved = new Set(["L", "APIKEY", "JSON", "TYPE"]);
      const extra = Object.fromEntries(Object.entries(a.params ?? {}).filter(([k]) => !reserved.has(k.toUpperCase())));
      const t = target(ctx, a.league, a.season);
      const raw = a.league_scoped ? await ctx.client.league(t, a.type, extra) : await ctx.client.global(t.season, a.type, extra);
      return respond("json", raw, () => "");
    }),
  );
}
