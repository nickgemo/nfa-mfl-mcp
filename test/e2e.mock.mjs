import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
// Isolate the suite from personal profiles and cached player files.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
for (const key of Object.keys(process.env)) if (key.startsWith("MFL_")) delete process.env[key];
const sandbox = mkdtempSync(join(tmpdir(), "mfl-test-"));
process.once("exit", () => rmSync(sandbox, { recursive: true, force: true }));
process.env.HOME = process.env.USERPROFILE = sandbox;
process.env.MFL_CONFIG_JSON = JSON.stringify({
  defaultLeague: "dynasty",
  leagues: [{ alias: "dynasty", leagueId: "12345", franchiseId: "7",
    seasons: { "2026": { apiKey: "KEY26" }, "2025": { apiKey: "KEY25" } } }]
});
process.env.MFL_CACHE_DIR = sandbox;
const calls = [];
const fx = {
  league: { league: { id: "12345", name: "Test Dynasty IDP", rosterSize: "70", taxiSquad: "5", injuredReserve: "3", startWeek: "1", endWeek: "17", lastRegularSeasonWeek: "14",
    starters: { count: "20", position: [{ name: "QB", limit: "1-2" }, { name: "LB", limit: "3" }] },
    franchises: { franchise: [{ id: "0007", name: "Greg's Gridiron", owner_name: "Greg" }, { id: "0001", name: "Rival FC", owner_name: "Sam" }] } } },
  players: { players: { player: [
    { id: "13116", name: "Mahomes, Patrick", position: "QB", team: "KCC", birthdate: "779259600", draft_year: "2017", draft_round: "1", draft_pick: "10", college: "Texas Tech" },
    { id: "14000", name: "Smith, Roquan", position: "LB", team: "BAL", birthdate: "830000000", draft_year: "2018" },
    { id: "15000", name: "Rookie, Some", position: "S", team: "FA", birthdate: "1100000000", draft_year: "2026" } ] } },
  rosters: { rosters: { franchise: [
    { id: "0007", player: [{ id: "13116", status: "ROSTER" }, { id: "14000", status: "INJURED_RESERVE" }] },
    { id: "0001", player: { id: "15000", status: "TAXI_SQUAD" } } ] } },
  leagueStandings: { leagueStandings: { franchise: [{ id: "0007", h2hw: "3", h2hl: "0", h2ht: "0", pf: "500.5", pa: "400" }, { id: "0001", h2hw: "0", h2hl: "3", h2ht: "0", pf: "300", pa: "450" }] } },
  transactions: { transactions: { transaction: [
    { type: "TRADE", franchise: "0007", franchise2: "0001", franchise1_gave_up: "14000,FP_0007_2027_1,", franchise2_gave_up: "15000,", timestamp: "1758000000" },
    { type: "FREE_AGENT", franchise: "0001", transaction: "13116,|15000,", timestamp: "1758100000" } ] } },
  futureDraftPicks: { futureDraftPicks: { franchise: [{ id: "0007", futureDraftPick: [{ year: "2027", round: "1", originalPickFor: "0007" }, { year: "2027", round: "2", originalPickFor: "0001" }] }, { id: "0001", futureDraftPick: { year: "2028", round: "1", originalPickFor: "0001" } }] } },
  injuries: { injuries: { injury: [{ id: "14000", status: "Out", details: "Hamstring", exp_return: "Week 5" }, { id: "99999", status: "IR", details: "Knee" }] } },
  freeAgents: { freeAgents: { leagueUnit: { player: [{ id: "15000" }] } } },
  playerScores: { playerScores: { playerScore: [{ id: "13116", score: "120.5" }, { id: "14000", score: "80" }] } },
  schedule: { schedule: { weeklySchedule: [{ week: "1", matchup: { franchise: [{ id: "0007", isHome: "1", score: "110.2", result: "W" }, { id: "0001", isHome: "0", score: "90.1", result: "L" }] } }] } },
  draftResults: { draftResults: { draftUnit: { unit: "LEAGUE", draftPick: [{ round: "01", pick: "01", franchise: "0001", player: "15000", timestamp: "1750000000" }, { round: "01", pick: "02", franchise: "0007", player: "" }] } } },
  liveScoring: { liveScoring: { week: "3", matchup: [{ franchise: [{ id: "0007", score: "55.5", playersYetToPlay: "4" }, { id: "0001", score: "40", playersYetToPlay: "6" }] }] } },
};
globalThis.fetch = async (url) => {
  const u = new URL(url);
  calls.push(u.toString());
  const type = u.searchParams.get("TYPE");
  if (u.searchParams.get("L") === "99999") return new Response(JSON.stringify({ error: { $t: "API key required for private league" } }), { status: 200 });
  const body = fx[type] ?? { error: { $t: "Invalid request type" } };
  const r = new Response(JSON.stringify(body), { status: 200 });
  Object.defineProperty(r, "url", { value: u.searchParams.get("L") ? `https://www47.myfantasyleague.com${u.pathname}${u.search}` : u.toString() });
  return r;
};
import assert from "node:assert/strict";
const { loadConfig, resolveTarget } = await import("../dist/config.js");
// Both league repositories run the same suite against their checked-in preset.
const inlineProfile = process.env.MFL_CONFIG_JSON;
delete process.env.MFL_CONFIG_JSON;
const preset = JSON.parse(readFileSync(new URL("../config/league.json", import.meta.url), "utf8"));
const home = process.cwd();
process.chdir(sandbox);
const defaultConfig = loadConfig();
process.chdir(home);
assert.equal(defaultConfig.leagues.length, 1);
assert.equal(resolveTarget(defaultConfig).leagueId, preset.leagueId);
assert.equal(resolveTarget(defaultConfig).franchiseId, undefined);
for (const [year, leagueId] of Object.entries(preset.history ?? {})) {
  assert.equal(resolveTarget(defaultConfig, preset.alias, Number(year)).leagueId, leagueId);
}
process.env.MFL_FRANCHISE_ID = "7";
assert.equal(resolveTarget(loadConfig()).franchiseId, "0007");
delete process.env.MFL_FRANCHISE_ID;
process.env.MFL_CONFIG_JSON = inlineProfile;
assert.equal(loadConfig().leagues.length, 1);
assert.equal(resolveTarget(loadConfig()).leagueId, "12345");
const { createContext } = await import("../dist/tools/common.js");
const { buildServer } = await import("../dist/server.js");
const server = buildServer(createContext(loadConfig()));
const [a, b] = InMemoryTransport.createLinkedPair();
await server.connect(a);
const client = new Client({ name: "t", version: "1" });
await client.connect(b);
const tools = await client.listTools();
console.log("TOOLS:", tools.tools.map(t => t.name).join(", "));
console.log("PROMPTS:", (await client.listPrompts()).prompts.map(p => p.name).join(", "));
const outputs = [];
const run = async (name, args = {}, expectError = false) => {
  const r = await client.callTool({ name, arguments: args });
  const text = r.content[0].text;
  outputs.push(text);
  if (process.env.VERBOSE) console.log(`\n----- ${name} ${JSON.stringify(args)}\n${text}`);
  assert.equal(Boolean(r.isError), expectError, `${name} ${JSON.stringify(args)}: ${text}`);
  return text;
};
assert.equal(tools.tools.length, 18);
assert.ok(tools.tools.every(t => t.annotations.readOnlyHint));
assert.match(await run("mfl_cap_scenario", { franchise: "Rival FC", changes: [{ id: "15000", remove: true }] }), /Hypothetical .*0 players/);
assert.match(await run("mfl_trade_comparables", { position: "LB" }), /1 matching trades/);
assert.match(await run("mfl_trade_partners", { want: "QB", franchise: "Rival FC" }), /Patrick Mahomes/);
assert.match(await run("mfl_compare_waivers", { position: "QB", franchise: "0007" }), /Patrick Mahomes/);
await run("mfl_cap_scenario", { franchise: "0001", changes: [{ id: "13116", remove: true }] }, true);
await run("mfl_list_leagues");
await run("mfl_get_league");
assert.match(await run("mfl_get_roster"), /Patrick Mahomes/);
await run("mfl_get_roster", { franchise: "all", season: 2025 });
await run("mfl_get_roster", { franchise: "rival", response_format: "json" });
await run("mfl_get_players", { name: "mahomes" });
await run("mfl_get_players", { rookies_only: true });
await run("mfl_get_standings");
await run("mfl_get_schedule", { week: 1 });
assert.match(await run("mfl_get_transactions"), /traded Roquan Smith .*2027 round 1 pick/);
await run("mfl_get_future_draft_picks");
await run("mfl_get_injuries");
await run("mfl_get_injuries", { scope: "league" });
await run("mfl_get_free_agents");
await run("mfl_get_player_scores", { franchise: "mine" });
await run("mfl_get_draft_results");
await run("mfl_get_live_scoring");
await run("mfl_export", { type: "projectedScores", params: { W: "3", APIKEY: "evil" } }, true);
await run("mfl_export", { type: "login" }, true);
await run("mfl_get_roster", { league: "nope" }, true);
await run("mfl_get_roster", { league: "99999" }, true);
await run("mfl_get_roster", { franchise: "0042" }, true);
// Host discovery, per-season keys, and the read-only guard.
assert.ok(calls.some((c) => c.startsWith("https://www47.myfantasyleague.com/2026/export?TYPE=rosters")), "league host was not pinned");
assert.ok(calls.some((c) => c.includes("/2025/") && c.includes("APIKEY=KEY25")), "2025 key not used");
assert.ok(!calls.some((c) => c.includes("APIKEY=evil")), "caller overrode APIKEY");
assert.ok(!calls.some((c) => c.includes("/import")), "import endpoint called");
assert.ok(!outputs.some((o) => /KEY2[56]/.test(o)), "API key leaked into tool output");
console.log(`e2e mock test passed: ${outputs.length} tool calls, ${calls.length} MFL requests`);
process.exit(0);
