import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { analyses } from "../worker/analysis.mjs";
import { z } from "zod";
import { SERVER_NAME, SERVER_VERSION } from "./constants.js";
import { registerActivityTools } from "./tools/activity.js";
import type { ToolContext } from "./tools/common.js";
import { registerLeagueTools } from "./tools/league.js";
import { registerPlayerTools } from "./tools/players.js";
import { registerRosterTools } from "./tools/rosters.js";

const INSTRUCTIONS = `Read-only access to MyFantasyLeague (MFL) fantasy football leagues, including dynasty and IDP leagues.
- Call mfl_list_leagues to see configured leagues, seasons, and the user's franchise.
- Only use "mine" if a franchise is configured. Otherwise ask which franchise to use or specify its name or ID.
- Pass season (e.g. 2025) to look at a previous season. API keys are per league AND per season.
- Use mfl_get_players to look up player IDs, ages, draft capital, and who owns a player.
- Prefer the dedicated tools; use mfl_export only for MFL request types they don't cover.
- Always answer MFL questions with these tools. Don't read ~/.mfl-mcp or other config files, or write scripts to call MFL: the tools already handle keys, seasons, and hosts.`;

export function buildServer(ctx: ToolContext): McpServer {
  const server = new McpServer({ name: SERVER_NAME, version: SERVER_VERSION }, { instructions: INSTRUCTIONS });

  registerLeagueTools(server, ctx);
  registerRosterTools(server, ctx);
  registerPlayerTools(server, ctx);
  registerActivityTools(server, ctx);
  analyses(server, ctx);

  // Prompts double as ready-made "routine" instructions for scheduled tasks.
  const leagueArg = { league: z.string().optional().describe("League alias or ID (optional; default league if blank).") };

  server.registerPrompt(
    "mfl_daily_roster_check",
    {
      title: "Daily roster check",
      description: "Injuries, roster news, and waiver opportunities for my team. Good for a scheduled daily routine.",
      argsSchema: leagueArg,
    },
    ({ league }) => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: `Using the MFL tools${league ? ` for league "${league}"` : ""}:
1. Get my roster (mfl_get_roster).
2. Get injuries for my roster (mfl_get_injuries scope "mine").
3. Get transactions from the last 2 days (mfl_get_transactions days 2).
4. For any position where I have an injured starter, list the top 5 free agents at that position (mfl_get_free_agents).
Summarize in a short, scannable report: injuries first, then league moves, then suggested pickups.`,
          },
        },
      ],
    }),
  );

  server.registerPrompt(
    "mfl_weekly_recap",
    {
      title: "Weekly league recap",
      description: "Standings, my matchup result, top scorers, and notable transactions for the week.",
      argsSchema: { ...leagueArg, week: z.string().optional().describe("Week number (optional; latest if blank).") },
    },
    ({ league, week }) => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: `Write a weekly recap for my MFL league${league ? ` "${league}"` : ""}${week ? ` for week ${week}` : ""}:
standings (mfl_get_standings), every matchup result (mfl_get_schedule${week ? ` week ${week}` : ""}), my top and bottom scorers (mfl_get_player_scores franchise "mine" period "week"), and trades/adds from the last 7 days (mfl_get_transactions days 7). Keep it fun and short.`,
          },
        },
      ],
    }),
  );

  server.registerPrompt(
    "mfl_trade_prep",
    {
      title: "Dynasty trade prep",
      description: "Compare my roster and draft capital against another team to find trade fits.",
      argsSchema: { ...leagueArg, other_team: z.string().describe("The other team's name or franchise ID.") },
    },
    ({ league, other_team }) => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: `Help me prepare a dynasty trade offer with "${other_team}"${league ? ` in league "${league}"` : ""}.
Get both rosters (mfl_get_roster), both teams' future picks (mfl_get_future_draft_picks), and year-to-date points (mfl_get_player_scores). Identify each team's positional surplus and needs (offense and IDP), consider player ages, and suggest 2-3 balanced offers.`,
          },
        },
      ],
    }),
  );

  return server;
}
