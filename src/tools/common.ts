import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import type { AppConfig, ResolvedTarget } from "../config.js";
import { resolveTarget } from "../config.js";
import { CHARACTER_LIMIT } from "../constants.js";
import { MflClient, MflError } from "../mfl/client.js";
import { LeagueCache } from "../mfl/league.js";
import { PlayerStore } from "../mfl/players.js";

export interface ToolContext {
  cfg: AppConfig;
  client: MflClient;
  players: PlayerStore;
  leagues: LeagueCache;
}

export function createContext(cfg: AppConfig): ToolContext {
  const client = new MflClient(cfg);
  return { cfg, client, players: new PlayerStore(client, cfg.cacheDir), leagues: new LeagueCache(client) };
}

/** Input fields shared by every league-scoped tool. */
export const leagueArgs = {
  league: z
    .string()
    .max(100)
    .optional()
    .describe(
      "Which league: a configured alias (see mfl_list_leagues), league name, or numeric MFL league ID. Omit for the default league.",
    ),
  season: z
    .number()
    .int()
    .min(2000)
    .max(2100)
    .optional()
    .describe("Season year, e.g. 2025 for last season. Omit for the league's default (usually current) season."),
  response_format: z
    .enum(["markdown", "json"])
    .default("markdown")
    .describe("'markdown' for readable output (default) or 'json' for structured data."),
};

export const weekArg = z
  .number()
  .int()
  .min(1)
  .max(22)
  .optional()
  .describe("NFL week number (1-22). Omit for the current week.");

export const readOnly = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
} as const;

export function target(ctx: ToolContext, league?: string, season?: number): ResolvedTarget {
  try {
    return resolveTarget(ctx.cfg, league, season);
  } catch (err) {
    throw new MflError((err as Error).message);
  }
}

export function header(t: ResolvedTarget, leagueName: string, title: string): string {
  return `# ${title}\n_${leagueName} · league ${t.leagueId} · ${t.season} season_\n`;
}

/** Build a tool result, truncating oversized text so it never floods the context window. */
export function respond(format: "markdown" | "json", data: unknown, markdown: () => string): CallToolResult {
  if (format === "json") {
    const text = fitJson(data);
    return { content: [{ type: "text", text }] };
  }
  let body = markdown();
  if (body.length > CHARACTER_LIMIT) {
    body =
      body.slice(0, CHARACTER_LIMIT) +
      `\n\n[Truncated at ${CHARACTER_LIMIT} characters. Narrow the request with filters such as franchise, position, week, or limit/offset.]`;
  }
  return { content: [{ type: "text", text: body }] };
}

/**
 * Serialize JSON within CHARACTER_LIMIT without ever cutting it mid-value: cutting leaves invalid JSON,
 * which agents then try to repair with scripts. Pretty-printed if it fits, else compact; if still too
 * big, the longest top-level array (e.g. paginated `items`) is shortened and paging fields updated.
 */
function fitJson(data: unknown): string {
  const pretty = JSON.stringify(data, null, 2);
  if (pretty.length <= CHARACTER_LIMIT) return pretty;
  const compact = JSON.stringify(data);
  if (compact.length <= CHARACTER_LIMIT || !data || typeof data !== "object" || Array.isArray(data)) {
    return compact.length <= CHARACTER_LIMIT
      ? compact
      : JSON.stringify({ truncated: true, note: `Result is over ${CHARACTER_LIMIT} characters. Narrow it with filters or limit/offset.` });
  }
  const obj = data as Record<string, unknown>;
  const key = Object.keys(obj)
    .filter((k) => Array.isArray(obj[k]))
    .sort((a, b) => JSON.stringify(obj[b]).length - JSON.stringify(obj[a]).length)[0];
  if (!key) return JSON.stringify({ truncated: true, note: `Result is over ${CHARACTER_LIMIT} characters. Narrow it with filters.` });
  const all = obj[key] as unknown[];
  const offset = typeof obj.offset === "number" ? obj.offset : 0;
  const build = (n: number) => {
    const out: Record<string, unknown> = { ...obj, [key]: all.slice(0, n) };
    if ("count" in obj) out.count = n;
    out.has_more = true;
    out.next_offset = offset + n;
    out.truncated = `Only the first ${n} of ${all.length} ${key} fit in one response. Call again with offset=${offset + n}, or narrow with filters.`;
    return JSON.stringify(out);
  };
  let lo = 0;
  let hi = all.length - 1;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (build(mid).length <= CHARACTER_LIMIT) lo = mid;
    else hi = mid - 1;
  }
  return build(lo);
}

export function toolError(err: unknown): CallToolResult {
  let msg: string;
  if (err instanceof MflError) {
    msg = `Error: ${err.message}${err.hint ? `\nHow to fix: ${err.hint}` : ""}`;
  } else if (err instanceof z.ZodError) {
    msg = `Error: invalid arguments. ${z.prettifyError(err)}`;
  } else {
    msg = `Error: ${err instanceof Error ? err.message : String(err)}`;
  }
  return { isError: true, content: [{ type: "text", text: msg }] };
}

/** Wrap a handler so every failure becomes an actionable tool error rather than a protocol error. */
export function safe<A>(fn: (args: A) => Promise<CallToolResult>): (args: A) => Promise<CallToolResult> {
  return async (args: A) => {
    try {
      return await fn(args);
    } catch (err) {
      return toolError(err);
    }
  };
}

export function table(headers: string[], rows: Array<Array<string | number | undefined | null>>): string {
  if (rows.length === 0) return "_None._";
  const esc = (v: string | number | undefined | null) => (v === undefined || v === null ? "" : String(v).replace(/\|/g, "\\|"));
  return [
    `| ${headers.join(" | ")} |`,
    `| ${headers.map(() => "---").join(" | ")} |`,
    ...rows.map((r) => `| ${r.map(esc).join(" | ")} |`),
  ].join("\n");
}

export function paginate<T>(items: T[], limit: number, offset: number) {
  const page = items.slice(offset, offset + limit);
  const hasMore = offset + page.length < items.length;
  return {
    total: items.length,
    count: page.length,
    offset,
    has_more: hasMore,
    next_offset: hasMore ? offset + page.length : undefined,
    items: page,
  };
}

export function pagingNote(p: { total: number; count: number; offset: number; has_more: boolean; next_offset?: number }): string {
  return `Showing ${p.count} of ${p.total}${p.offset ? ` (from #${p.offset + 1})` : ""}.${
    p.has_more ? ` More available: call again with offset=${p.next_offset}.` : ""
  }`;
}
