# Worker transport

Run `npm ci` and `npm run build:worker`. The result is a single ES module at `dist/server/index.js`. It supports stateless JSON-RPC at `POST /mcp`, including discovery, initialization, tool listing and tool calls. The host must protect the route. This transport reads public MFL exports only and does not implement its own sign-in.

The Worker bundles the league preset from `config/league.json`. Set the optional `MFL_FRANCHISE_ID` binding only for a personal deployment. In a shared deployment leave it unset. Each call can specify a team name or franchise ID. The shared caches hold league reports and player data, never a caller’s franchise selection. Rosters and free agents can be cached for 15 seconds, settings for five minutes and player profiles for twelve hours. Live scores bypass the report cache.

Use `GET /?check=1` to verify access. With no team configured, it reports the number of franchises. With a team configured, it checks the roster count. No player data is displayed. Run `npm run test:worker` for the offline integration suite.
