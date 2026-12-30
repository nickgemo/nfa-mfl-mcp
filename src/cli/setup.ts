/**
 * `mfl-mcp-server setup`  - interactive wizard that writes ~/.mfl-mcp/config.json
 * `mfl-mcp-server doctor` - checks every configured league/season against MFL
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import {
  type ConfigFile,
  ConfigFileSchema,
  type LeagueConfig,
  configFilePath,
  loadConfig,
  normalizeFranchiseId,
  resolveTarget,
} from "../config.js";
import { DEFAULT_USER_AGENT, currentMflSeason } from "../constants.js";
import { MflClient, MflError } from "../mfl/client.js";
import { LeagueCache } from "../mfl/league.js";
import { dig, toArray } from "../mfl/normalize.js";
import { CLIENTS, claudeCodeAddArgs, detectInstalledClients, printSnippet, writableConfigPath, writeAntigravityPermissions, writeSnippet } from "./snippets.js";

/** Accept a raw ID or a pasted MFL URL (".../2026/home/12345" or "...?L=12345"). */
export function parseLeagueId(s: string): string | undefined {
  const t = s.trim();
  if (/^\d{3,6}$/.test(t)) return t;
  const m = /[?&]L=(\d+)/i.exec(t) ?? /\/home\/(\d+)/i.exec(t) ?? /\/(\d{4,6})(?:[/?#]|$)/.exec(t);
  return m?.[1];
}

function readExisting(file: string): ConfigFile {
  if (!fs.existsSync(file)) return { leagues: [] };
  try {
    return ConfigFileSchema.parse(JSON.parse(fs.readFileSync(file, "utf8")));
  } catch {
    const backup = `${file}.bak-${Date.now()}`;
    fs.copyFileSync(file, backup);
    console.log(`Existing config was unreadable; saved a backup to ${backup}.`);
    return { leagues: [] };
  }
}

export async function runSetup(): Promise<void> {
  const rl = readline.createInterface({ input, output });
  const ask = async (q: string, def?: string): Promise<string> => {
    const a = (await rl.question(def ? `${q} [${def}]: ` : `${q}: `)).trim();
    return a || def || "";
  };
  const file = configFilePath();
  const existing = readExisting(file);

  console.log(`
MFL MCP server setup
====================
This saves your league settings to ${file} (only readable by you).
Have these ready (see the README section "Find your MFL info"):
  1. API client name - the name you registered at MFL's API client page
                       (https://www41.myfantasyleague.com/${currentMflSeason()}/csetup?L=&C=APICLI)
  2. League ID       - the number in your league's web address
  3. API key         - from your league's Help > Developer's API page, one per season
  4. (Optional) API keys for previous seasons you want to look back at
`);

  const userAgent = await ask(
    "Registered MFL API client name (sent as the User-Agent on every request)",
    existing.userAgent && existing.userAgent !== DEFAULT_USER_AGENT ? existing.userAgent : undefined,
  );
  if (!userAgent) console.log("  No client name given. MFL may throttle or block unregistered clients; you can re-run setup later.\n");

  const leagues: LeagueConfig[] = [...existing.leagues];
  let defaultLeague = existing.defaultLeague;

  for (;;) {
    let leagueId: string | undefined;
    while (!leagueId) {
      leagueId = parseLeagueId(await ask("League ID (or paste your league's web address)"));
      if (!leagueId) console.log("  That doesn't look like an MFL league ID. It's a 4-6 digit number, e.g. 12345.");
    }
    const alias = (await ask('Short nickname for this league (used when you have several, e.g. "dynasty")', leagues.length ? `league${leagues.length + 1}` : "main"))
      .replace(/\s+/g, "-")
      .toLowerCase();
    const seasonStr = await ask("Current season year", String(currentMflSeason()));
    const season = Number(seasonStr);
    const apiKey = await ask(`API key for ${season} (leave blank only if the league is public)`);

    const draft: LeagueConfig = { alias, leagueId, seasons: { [season]: { apiKey: apiKey || undefined } }, defaultSeason: season };
    const client = new MflClient({ userAgent: userAgent || DEFAULT_USER_AGENT, leagues: [draft], sources: [] });
    const cache = new LeagueCache(client);

    let franchiseId: string | undefined;
    try {
      const info = await cache.get(resolveTarget({ userAgent: "", leagues: [draft], sources: [] }, alias, season));
      draft.name = info.name;
      console.log(`\n  Connected to "${info.name}". Which team is yours?`);
      info.franchises.forEach((f, i) => console.log(`   ${String(i + 1).padStart(2)}. ${f.name}${f.ownerName ? ` (${f.ownerName})` : ""}  [${f.id}]`));
      const pick = await ask("  Enter the number next to your team (blank to skip)");
      const idx = Number(pick) - 1;
      if (pick && info.franchises[idx]) franchiseId = info.franchises[idx].id;
      else if (pick) franchiseId = normalizeFranchiseId(pick);
      // Confirm the key can read a private endpoint.
      await client.league(resolveTarget({ userAgent: "", leagues: [draft], sources: [] }, alias, season), "rosters", {
        FRANCHISE: franchiseId,
      });
      console.log("  Rosters readable. ✔");
    } catch (err) {
      const e = err as MflError;
      console.log(`\n  Could not verify with MFL: ${e.message}${e.hint ? `\n  ${e.hint}` : ""}`);
      franchiseId = normalizeFranchiseId(await ask("  Your franchise ID if you know it, e.g. 0007 (blank to skip)"));
      console.log("  Saving anyway; run `node dist/index.js doctor` after fixing the key.");
    }
    if (franchiseId) draft.franchiseId = franchiseId;

    for (;;) {
      const more = await ask(`Add another season for "${alias}" (e.g. ${season - 1})? Enter a year, or blank to finish`);
      if (!/^\d{4}$/.test(more)) break;
      const key = await ask(`  API key for ${more}`);
      const otherId = parseLeagueId(await ask(`  League ID in ${more}`, leagueId)) ?? leagueId;
      draft.seasons[more] = { apiKey: key || undefined, ...(otherId !== leagueId ? { leagueId: otherId } : {}) };
    }

    const i = leagues.findIndex((l) => l.alias === alias);
    if (i >= 0) leagues[i] = draft;
    else leagues.push(draft);
    if (!defaultLeague) defaultLeague = alias;

    if ((await ask("Add another league? (y/N)", "n")).toLowerCase() !== "y") break;
  }

  if (leagues.length > 1) defaultLeague = await ask(`Default league (${leagues.map((l) => l.alias).join(", ")})`, defaultLeague);

  const out: ConfigFile = { ...existing, ...(userAgent ? { userAgent } : {}), defaultLeague, leagues };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(out, null, 2) + "\n", { mode: 0o600 });
  try {
    fs.chmodSync(file, 0o600);
  } catch {
    /* Windows */
  }
  console.log(`\nSaved ${file}.`);

  const detected = detectInstalledClients();
  if (detected.length) console.log(`\nFound these AI apps on this computer: ${detected.join(", ")}`);
  const answer = await ask(
    `Connect which apps? Comma list of ${CLIENTS.join(", ")}, or "all"`,
    detected.length ? detected.join(",") : "claude-desktop",
  );
  const picked = answer.toLowerCase() === "all" ? [...CLIENTS] : CLIENTS.filter((c) => answer.toLowerCase().split(/[\s,]+/).includes(c));
  for (const c of picked.length ? picked : (["claude-desktop"] as const)) {
    console.log(`\n--- ${c} ---`);
    if (c === "claude-code" && (await ask("Run `claude mcp add` for you? (Y/n)", "y")).toLowerCase() !== "n") {
      try {
        execFileSync("claude", claudeCodeAddArgs, { stdio: "inherit", shell: process.platform === "win32" });
        console.log("  Added. Start `claude` and run /mcp to confirm.");
        continue;
      } catch {
        console.log("  That didn't work (mfl may already be added; `claude mcp list` shows it). Here's the command to run yourself:");
      }
    }
    const target = writableConfigPath(c);
    if (target && (await ask(`Add mfl to ${target} for you? (Y/n)`, "y")).toLowerCase() !== "n") {
      try {
        const written = writeSnippet(c);
        console.log(`  Added mfl to ${written}.${fs.existsSync(`${written}.bak`) ? ` Previous version saved as ${written}.bak.` : ""}`);
        if (c === "antigravity") {
          console.log(`  Pre-approved the read-only mfl tools in ${writeAntigravityPermissions()}.`);
          console.log("  Start it from your home folder (cd ~ && agy), not inside a code project, then run /mcp to confirm.");
        } else {
          console.log(
            c === "claude-desktop"
              ? "  Fully quit Claude Desktop (Cmd+Q / tray icon > Quit) and reopen it; mfl appears under the tools menu in the chat box."
              : `  Restart ${c} and run /mcp to confirm.`,
          );
        }
        continue;
      } catch (err) {
        console.log(`  ${(err as Error).message}`);
      }
    }
    printSnippet(c);
  }
  rl.close();
  console.log("Then ask your AI: \"Show my MFL roster.\"\n");
}

export async function runDoctor(): Promise<void> {
  let ok = true;
  const cfg = loadConfig();
  console.log(`Config sources: ${cfg.sources.join(", ") || "none found"}`);
  if (cfg.userAgent === DEFAULT_USER_AGENT) {
    console.log(
      `⚠ No registered MFL API client name set (sending "${DEFAULT_USER_AGENT}"). Register one at\n` +
        `    https://www41.myfantasyleague.com/${currentMflSeason()}/csetup?L=&C=APICLI\n` +
        `  then add "userAgent" to your config (re-run setup) or set MFL_USER_AGENT.`,
    );
  } else {
    console.log(`API client name (User-Agent): ${cfg.userAgent}`);
  }
  if (cfg.leagues.length === 0) {
    console.log("No leagues configured. Run: node dist/index.js setup");
    process.exitCode = 1;
    return;
  }
  const client = new MflClient(cfg);
  const cache = new LeagueCache(client);
  for (const l of cfg.leagues) {
    const seasons = Object.keys(l.seasons).length ? Object.keys(l.seasons).map(Number) : [undefined];
    for (const s of seasons) {
      const t = resolveTarget(cfg, l.alias, s);
      const label = `${l.alias} ${t.season} (league ${t.leagueId})`;
      try {
        const info = await cache.get(t);
        const raw = await client.league(t, "rosters", { FRANCHISE: t.franchiseId });
        const n = toArray<Record<string, unknown>>(dig(raw, "rosters", "franchise")).reduce(
          (acc, f) => acc + toArray(f.player).length,
          0,
        );
        const mine = t.franchiseId ? info.franchises.find((f) => f.id === t.franchiseId)?.name ?? `⚠ franchise ${t.franchiseId} not found` : "no franchise set";
        console.log(`✔ ${label}: "${info.name}", your team: ${mine}, ${n} rostered players read`);
      } catch (err) {
        ok = false;
        const e = err as MflError;
        console.log(`✘ ${label}: ${e.message}${e.hint ? `\n    ${e.hint}` : ""}`);
      }
    }
  }
  process.exitCode = ok ? 0 : 1;
}
