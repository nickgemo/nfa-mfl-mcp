#!/usr/bin/env node
/**
 * mfl-mcp-server
 *
 *   mfl-mcp-server                 Run as a local MCP server over stdio (what AI apps launch)
 *   mfl-mcp-server serve --http    Run as a hosted Streamable HTTP server
 *   mfl-mcp-server setup           Interactive setup wizard
 *   mfl-mcp-server doctor          Test every configured league and season
 *   mfl-mcp-server config <app>    Print connection settings for an AI app
 *   mfl-mcp-server --help | --version
 */
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CLIENTS, type Client, printSnippet, writableConfigPath, writeAntigravityPermissions, writeSnippet } from "./cli/snippets.js";
import { loadConfig } from "./config.js";
import { SERVER_NAME, SERVER_VERSION } from "./constants.js";
import { buildServer } from "./server.js";
import { createContext } from "./tools/common.js";

const HELP = `${SERVER_NAME} ${SERVER_VERSION}: MyFantasyLeague tools for AI assistants (MCP)

Usage:
  node dist/index.js                   Start the local server (your AI app runs this for you)
  node dist/index.js setup             Set up your leagues (creates ~/.mfl-mcp/config.json)
  node dist/index.js doctor            Check that every league/season connects
  node dist/index.js config <app>      Show connection settings: ${CLIENTS.join(", ")}, all
        [--write]                         Add mfl to that app's config file for you (claude-desktop, antigravity, gemini-cli, cursor, windsurf)
  node dist/index.js hosted-env        Print the secrets to paste into a cloud host
  node dist/index.js serve --http      Hosted mode (for cloud routines, claude.ai, ChatGPT)
        [--port 3000] [--host 0.0.0.0]    Env: PORT, MFL_HTTP_HOST, MFL_MCP_SECRET

Config: MFL_CONFIG=/path/config.json, MFL_CONFIG_JSON='{...}', or MFL_LEAGUE_ID / MFL_FRANCHISE_ID /
        MFL_SEASON / MFL_API_KEY / MFL_API_KEY_2025 environment variables.
        MFL_USER_AGENT sets your registered MFL API client name.
Defaults: config/league.json. Set MFL_FRANCHISE_ID to enable "mine".`;

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const cmd = args[0];

  if (cmd === "--help" || cmd === "-h" || cmd === "help") {
    console.log(HELP);
    return;
  }
  if (cmd === "--version" || cmd === "-v") {
    console.log(SERVER_VERSION);
    return;
  }
  if (cmd === "setup") {
    const { runSetup } = await import("./cli/setup.js");
    await runSetup();
    return;
  }
  if (cmd === "doctor") {
    const { runDoctor } = await import("./cli/setup.js");
    await runDoctor();
    return;
  }
  if (cmd === "hosted-env") {
    // Print the two secrets a cloud host needs, built from the local config.
    const { randomBytes } = await import("node:crypto");
    const cfg = loadConfig();
    if (cfg.leagues.length === 0) {
      console.error("No leagues configured yet. Run `node dist/index.js setup` first.");
      process.exitCode = 1;
      return;
    }
    const json = JSON.stringify({ userAgent: cfg.userAgent, defaultLeague: cfg.defaultLeague, leagues: cfg.leagues });
    console.log("Add these two values as SECRET environment variables on your host.");
    console.log("Treat both like passwords: they grant read access to your leagues.\n");
    console.log(`MFL_MCP_SECRET=${randomBytes(24).toString("hex")}\n`);
    console.log(`MFL_CONFIG_JSON=${json}\n`);
    console.log("Your connector URL will be: https://<your-host>/mcp/<MFL_MCP_SECRET>");
    return;
  }
  if (cmd === "config") {
    const which = args[1] ?? "all";
    const list = which === "all" ? [...CLIENTS] : CLIENTS.filter((c) => c === which);
    if (list.length === 0) {
      console.error(`Unknown app "${which}". Choose one of: ${CLIENTS.join(", ")}, all`);
      process.exitCode = 1;
      return;
    }
    if (args.includes("--write")) {
      for (const c of which === "all" ? list.filter((x) => writableConfigPath(x as Client)) : list) {
        try {
          console.log(`Added mfl to ${writeSnippet(c as Client)}`);
          if (c === "antigravity") console.log(`Pre-approved the read-only mfl tools in ${writeAntigravityPermissions()}`);
        } catch (err) {
          console.error((err as Error).message);
          process.exitCode = 1;
        }
      }
      return;
    }
    list.forEach((c) => printSnippet(c as Client));
    return;
  }

  const cfg = loadConfig();
  const ctx = createContext(cfg);
  const wantHttp = (cmd === "serve" && args.includes("--http")) || process.env.MFL_TRANSPORT === "http";

  if (wantHttp) {
    const { runHttp } = await import("./http.js");
    await runHttp(ctx, {
      host: flag(args, "--host") ?? process.env.MFL_HTTP_HOST ?? "127.0.0.1",
      port: Number(flag(args, "--port") ?? process.env.PORT ?? 3000),
      secret: process.env.MFL_MCP_SECRET?.trim() || undefined,
      allowNoAuth: process.env.MFL_MCP_ALLOW_NO_AUTH === "true",
    });
    return;
  }

  // stdio: stdout is the protocol channel, so all logging goes to stderr.
  // If the AI app closes the pipe, exit quietly instead of crashing.
  process.stdout.on("error", (err: NodeJS.ErrnoException) => {
    if (err.code === "EPIPE") process.exit(0);
  });
  const server = buildServer(ctx);
  await server.connect(new StdioServerTransport());
  console.error(
    `${SERVER_NAME} ${SERVER_VERSION} running on stdio. Leagues: ${
      cfg.leagues.map((l) => l.alias).join(", ") || "none configured (run `node dist/index.js setup`)"
    }`,
  );
}

main().catch((err) => {
  console.error(`Fatal: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
