# NFA MFL MCP

Read-only tools for **National Football Alliance** on [MyFantasyLeague](https://www.myfantasyleague.com/2026/home/72525). Any manager can use the same installation. No franchise is selected by default.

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

The league preset lives in [config/league.json](config/league.json). The NFA history starts in 2020 and uses the same league ID for each recorded season. To query another year, pass `season`. The default season changes in March. Check that franchise IDs still refer to the intended teams when comparing years.

## Four analysis tools

| Tool | What it returns |
| --- | --- |
| `mfl_cap_scenario` | Current salary, contract years and estimated room by roster status. Simulate a cut or supply a replacement salary or remaining term. |
| `mfl_trade_comparables` | Both sides of completed deals, including original draft pick owners. Filter by team, position or player. Searches up to 500 trades per season. |
| `mfl_trade_partners` | Potential partners ranked by active depth at the position sought, then scarcity at the position offered and trading activity. |
| `mfl_compare_waivers` | Available players alongside the selected roster using league year-to-date scoring. Includes grouped DL and DB positions. |

The selected franchise’s cap takes precedence over the league cap. Missing contract years are flagged as unknown. Estimates exclude penalties, credits, future escalations and special offseason bylaws. Salary and years are independent inputs. A term change alone leaves pay unchanged. No tool submits a transaction, lineup or waiver claim.

The other 14 tools cover league settings, roster and player searches, standings, schedule, draft results, picks, transactions, injuries, free agents, scoring and MFL reports. Responses return a single bounded representation. Use position and franchise filters to keep results short.

## Deployment and configuration

The [Worker transport](worker/README.md) uses the same league preset as the Node server. Both expose 18 tools. The Worker uses public reports and expects host authentication. For Node, an existing `~/.mfl-mcp/config.json`, `MFL_CONFIG`, `MFL_CONFIG_JSON` or `MFL_LEAGUE_ID` can override the bundled league. Check `mfl_list_leagues` if an unexpected league appears. Set `MFL_USER_AGENT` to your registered client name where applicable. Keep any private API keys in the runtime environment.

Based on [gsypolt/mfl-mcp-server](https://github.com/gsypolt/mfl-mcp-server/tree/1b7a09381e5681bf4271a20b4d08aae002c97426), distributed under the [MIT license](LICENSE).
