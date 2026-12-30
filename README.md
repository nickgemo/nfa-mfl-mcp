# NFA MFL MCP

Connect an MCP-compatible assistant to **National Football Alliance** on [MyFantasyLeague](https://www.myfantasyleague.com/2026/home/72525). Run the server locally or host it yourself, then choose your franchise by name or ID. No team is selected by default.

This fork includes **18 read-only tools** in one install. You get [all 14 standard MFL tools](#14-standard-mfl-tools) from [the original server](https://github.com/gsypolt/mfl-mcp-server/tree/1b7a09381e5681bf4271a20b4d08aae002c97426) plus [4 analysis tools](#4-analysis-tools) for cap scenarios, past trades, trade partners and waivers. The server can’t submit trades, waiver claims or lineups.

[Quick start](#quick-start) · [Choose a team](#choose-a-team) · [Deployment](#deployment-and-configuration)

## Questions to try

For questions about “my team,” tell your assistant your franchise name first.

- “Which 2027 picks does my NFA team own, and which teams did they originally belong to?”
- “Which teams are deep at WR but thin at RB? Show me their WR salaries and how often those teams trade.”
- “Compare the top five available DBs with the ones on my roster using our scoring so far this season.”

## 14 standard MFL tools

These tools are available in both the Node server and the [Worker](worker/README.md). Use team, position or week filters where available to keep results short.

| Tool | What you can look up |
| --- | --- |
| `mfl_list_leagues` | Configured leagues, seasons and any default franchise. |
| `mfl_get_league` | Team names and IDs, divisions, roster limits and starting lineup rules. |
| `mfl_get_roster` | One team or every roster, including salaries, contracts, IR and taxi status. |
| `mfl_get_players` | Offensive players and IDPs by name, position or NFL team, plus fantasy ownership. |
| `mfl_get_standings` | Records, points for and against, and division standings. |
| `mfl_get_schedule` | Weekly matchups and completed game results. |
| `mfl_get_transactions` | Trades, adds, drops, waiver results and IR or taxi moves. |
| `mfl_get_future_draft_picks` | Future picks by year and round, including current and original owners. |
| `mfl_get_draft_results` | Draft selections by round, pick, team and player for a given season. |
| `mfl_get_injuries` | NFL injury reports for a configured team, all rostered players or the entire NFL. |
| `mfl_get_free_agents` | Available players ranked by year-to-date points under league scoring. |
| `mfl_get_player_scores` | Weekly points, season totals or averages under league scoring. |
| `mfl_get_live_scoring` | Matchup scores and players yet to play. JSON also includes time remaining. |
| `mfl_export` | Other MFL reports, such as projections, trade bait and playoff brackets. |

The Worker only reads public data for NFA and limits `mfl_export` to [specific reports and filters](worker/server.mjs). Node supports additional read-only exports and can use a configured MFL API key for restricted reports.

## 4 analysis tools

| Tool | What it returns |
| --- | --- |
| `mfl_cap_scenario` | Current salary, contract years and estimated room by roster status. Simulate a cut or supply a replacement salary or remaining term. |
| `mfl_trade_comparables` | Both sides of completed deals, including original draft pick owners. Filter by team, position or player. Searches up to 500 trades per season. |
| `mfl_trade_partners` | Potential partners ranked by active depth at the position sought, then scarcity at the position offered and trading activity. |
| `mfl_compare_waivers` | Available players alongside the selected roster using league year-to-date scoring. Includes grouped DL and DB positions. |

The selected franchise’s cap takes precedence over the league cap. Missing contract years are flagged as unknown. Estimates exclude penalties, credits, future escalations and special offseason bylaws. Salary and years are independent inputs. A term change alone leaves pay unchanged.

## Quick start

Use Node.js 22 or newer. From the repository root, install the locked dependencies and run the offline tests.

```sh
npm ci
npm test
```

For a local MCP client, use `node` as the command and the absolute path to this checkout’s `dist/index.js` as its argument. Run `node dist/index.js config cursor` for a ready-to-copy example. To run over HTTP on localhost, use `npm run start:http`. Use `MFL_MCP_SECRET` to protect remote Node deployments.

## Choose a team

1. Call `mfl_get_league` for the franchise names and IDs.
2. Pass the team name or ID as `franchise`. Use `all` to request every roster or every team's future picks.
3. For a personal installation, set `MFL_FRANCHISE_ID` in the client environment to enable `mine`. Explicit selections override that default. Leave it unset for shared use.

The league preset lives in [config/league.json](config/league.json). NFA history starts in 2020 and uses the same league ID for each recorded season. To query another year, pass `season`. The default season changes in March. Check that franchise IDs still refer to the intended teams when comparing years.

## Deployment and configuration

Both versions use the same league preset and expose the same 18 tools. Your host must protect the [Worker endpoint](worker/README.md). Node also includes three prompt templates for a daily roster check, a weekly recap and trade prep.

For Node, an existing `~/.mfl-mcp/config.json`, `MFL_CONFIG`, `MFL_CONFIG_JSON` or `MFL_LEAGUE_ID` can override the bundled league. Check `mfl_list_leagues` if an unexpected league appears. Set `MFL_USER_AGENT` to your registered client name where applicable. Keep any private API keys in the runtime environment.

Based on [gsypolt/mfl-mcp-server](https://github.com/gsypolt/mfl-mcp-server/tree/1b7a09381e5681bf4271a20b4d08aae002c97426), distributed under the [MIT license](LICENSE).
