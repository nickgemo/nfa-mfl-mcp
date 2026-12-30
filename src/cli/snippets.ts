/** Paste-ready configuration for popular MCP clients (local/stdio mode). */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const CLIENTS = ["claude-desktop", "claude-code", "cursor", "vscode", "gemini-cli", "antigravity", "windsurf"] as const;
export type Client = (typeof CLIENTS)[number];

// Always start the installed fork, even when the original launch used npx.
const local = { command: process.execPath, args: [fileURLToPath(new URL("../../dist/index.js", import.meta.url))] };

/** Arguments for `claude mcp add` that register this server for every project. */
export const claudeCodeAddArgs = ["mcp", "add", "--scope", "user", "mfl", "--", local.command, ...local.args];

export function snippet(client: Client): { where: string; text: string } {
  switch (client) {
    case "claude-desktop":
      return {
        where:
          "Claude Desktop > Settings > Developer > Edit Config (claude_desktop_config.json). Merge into \"mcpServers\", save, then fully quit and reopen Claude.",
        text: JSON.stringify({ mcpServers: { mfl: local } }, null, 2),
      };
    case "claude-code":
      return {
        where: "Run in a terminal (user scope makes it available in every project):",
        text: `claude mcp add --scope user mfl -- ${[local.command, ...local.args].map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(" ")}`,
      };
    case "cursor":
      return {
        where: "Cursor: ~/.cursor/mcp.json (or Settings > MCP > Add new global MCP server).",
        text: JSON.stringify({ mcpServers: { mfl: local } }, null, 2),
      };
    case "vscode":
      return {
        where: "VS Code (GitHub Copilot agent mode): Command Palette > \"MCP: Open User Configuration\" (mcp.json).",
        text: JSON.stringify({ servers: { mfl: { type: "stdio", ...local } } }, null, 2),
      };
    case "gemini-cli":
      return {
        where: "Gemini CLI: ~/.gemini/settings.json. Merge into \"mcpServers\", restart, then run /mcp to confirm.",
        text: JSON.stringify({ mcpServers: { mfl: local } }, null, 2),
      };
    case "antigravity":
      return {
        where:
          "Google Antigravity: ~/.gemini/config/mcp_config.json (or Settings > Customizations > Installed MCP Servers). Merge into \"mcpServers\", then check /mcp.",
        text: JSON.stringify({ mcpServers: { mfl: local } }, null, 2),
      };
    case "windsurf":
      return {
        where: "Windsurf: ~/.codeium/windsurf/mcp_config.json (or Settings > Cascade > MCP servers > View raw config).",
        text: JSON.stringify({ mcpServers: { mfl: local } }, null, 2),
      };
  }
}

/** Config files that use the shared `{"mcpServers": {...}}` shape, so `mfl` can be merged in for the user. */
const CLAUDE_DESKTOP_DIR =
  process.platform === "darwin"
    ? path.join(os.homedir(), "Library", "Application Support", "Claude")
    : process.platform === "win32"
      ? path.join(process.env.APPDATA ?? path.join(os.homedir(), "AppData", "Roaming"), "Claude")
      : path.join(os.homedir(), ".config", "Claude");

const WRITABLE: Partial<Record<Client, string>> = {
  "claude-desktop": path.join(CLAUDE_DESKTOP_DIR, "claude_desktop_config.json"),
  antigravity: path.join(os.homedir(), ".gemini", "config", "mcp_config.json"),
  "gemini-cli": path.join(os.homedir(), ".gemini", "settings.json"),
  cursor: path.join(os.homedir(), ".cursor", "mcp.json"),
  windsurf: path.join(os.homedir(), ".codeium", "windsurf", "mcp_config.json"),
};

/** Antigravity CLI keeps tool permissions in its own settings file, separate from mcp_config.json. */
const ANTIGRAVITY_SETTINGS = path.join(os.homedir(), ".gemini", "antigravity-cli", "settings.json");

/** Read a JSON config, backing it up first. Empty or missing files count as `{}`; invalid JSON throws. */
function readJsonForUpdate(file: string): Record<string, unknown> {
  if (!fs.existsSync(file)) return {};
  const raw = fs.readFileSync(file, "utf8").trim();
  if (!raw) return {};
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    throw new Error(`${file} isn't valid JSON, so it was left unchanged. Fix it or paste the snippet by hand.`);
  }
  fs.copyFileSync(file, `${file}.bak`);
  return parsed;
}

function writeJson(file: string, value: unknown, mode?: number): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + "\n", mode === undefined ? undefined : { mode });
}

/**
 * Pre-approve every mfl tool in Antigravity CLI (they are all read-only), and stop the agent from
 * reading the MFL config file directly, since that file holds API keys the tools already use.
 */
export function writeAntigravityPermissions(): string {
  const settings = readJsonForUpdate(ANTIGRAVITY_SETTINGS);
  const perms = (settings.permissions ?? {}) as { allow?: string[]; deny?: string[]; [k: string]: unknown };
  const add = (list: string[] | undefined, rule: string) => (list?.includes(rule) ? list : [...(list ?? []), rule]);
  settings.permissions = {
    ...perms,
    allow: add(perms.allow, "mcp(mfl/*)"),
    deny: add(perms.deny, `read_file(${path.join(os.homedir(), ".mfl-mcp")})`),
  };
  writeJson(ANTIGRAVITY_SETTINGS, settings, 0o600);
  return ANTIGRAVITY_SETTINGS;
}

function onPath(bin: string): boolean {
  const exts = process.platform === "win32" ? [".exe", ".cmd", ".bat", ""] : [""];
  return (process.env.PATH ?? "")
    .split(path.delimiter)
    .some((dir) => dir && exts.some((ext) => fs.existsSync(path.join(dir, bin + ext))));
}

/** Best guess at which MCP apps are installed, so the setup wizard can offer to connect them. */
export function detectInstalledClients(): Client[] {
  const home = os.homedir();
  const exists = (...p: string[]) => fs.existsSync(path.join(...p));
  const found: Record<Client, boolean> = {
    "claude-desktop": fs.existsSync(CLAUDE_DESKTOP_DIR),
    "claude-code": onPath("claude"),
    cursor: exists(home, ".cursor"),
    vscode: onPath("code"),
    "gemini-cli": onPath("gemini"),
    antigravity: onPath("agy") || exists(home, ".local", "bin", "agy") || exists(home, ".gemini", "antigravity-cli"),
    windsurf: exists(home, ".codeium", "windsurf"),
  };
  return CLIENTS.filter((c) => found[c]);
}

export function writableConfigPath(client: Client): string | undefined {
  return WRITABLE[client];
}

/**
 * Add (or replace) the `mfl` entry in the app's MCP config file, keeping everything else.
 * Refuses to touch a file that isn't valid JSON rather than risk losing the user's settings.
 */
export function writeSnippet(client: Client): string {
  const file = WRITABLE[client];
  if (!file) throw new Error(`Automatic setup isn't supported for ${client}; paste the snippet instead.`);
  const current = readJsonForUpdate(file);
  const servers = (current.mcpServers ?? {}) as Record<string, unknown>;
  writeJson(file, { ...current, mcpServers: { ...servers, mfl: local } });
  return file;
}

export function printSnippet(client: Client): void {
  const s = snippet(client);
  console.log(`\n=== ${client} ===\n${s.where}\n\n${s.text}\n`);
}
