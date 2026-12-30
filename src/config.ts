/**
 * Configuration loading.
 *
 * Sources, merged in this order (later wins for the same league alias):
 *   1. Config file: the MFL_CONFIG env var path, else ~/.mfl-mcp/config.json
 *   2. MFL_CONFIG_JSON env var (inline JSON, handy for hosted deployments)
 *   3. Simple env vars for a single league (used by the Claude Desktop bundle):
 *      MFL_LEAGUE_ID, MFL_FRANCHISE_ID, MFL_SEASON, MFL_API_KEY,
 *      MFL_PREVIOUS_SEASON_API_KEY, MFL_API_KEY_<YEAR>, MFL_LEAGUE_ALIAS
 *
 * Any apiKey value may be written as "env:VAR_NAME" so the secret itself lives
 * in an environment variable instead of the file.
 */
import fs from "node:fs";
import { z } from "zod";
import { DEFAULT_CONFIG_PATH, DEFAULT_USER_AGENT, currentMflSeason } from "./constants.js";

export const SeasonSchema = z.object({
  apiKey: z.string().optional(),
  leagueId: z.string().regex(/^\d+$/).optional(),
  franchiseId: z.string().optional(),
});

export const LeagueSchema = z.object({
  alias: z.string().min(1),
  name: z.string().optional(),
  leagueId: z.string().regex(/^\d+$/, 'leagueId must be digits only, e.g. "12345"'),
  franchiseId: z.string().optional(),
  defaultSeason: z.number().int().optional(),
  seasons: z.record(z.string().regex(/^\d{4}$/, "season keys must be 4-digit years"), SeasonSchema).default({}),
});

export const ConfigFileSchema = z.object({
  $schema: z.string().optional(),
  defaultLeague: z.string().optional(),
  userAgent: z.string().optional(),
  cacheDir: z.string().optional(),
  leagues: z.array(LeagueSchema).default([]),
});

export type LeagueConfig = z.infer<typeof LeagueSchema>;
export type ConfigFile = z.infer<typeof ConfigFileSchema>;

export interface AppConfig {
  defaultLeague?: string;
  userAgent: string;
  cacheDir?: string;
  leagues: LeagueConfig[];
  sources: string[];
}

/** What a tool call resolves to after applying league/season defaults. */
export interface ResolvedTarget {
  alias: string;
  name?: string;
  leagueId: string;
  season: number;
  apiKey?: string;
  franchiseId?: string;
  configured: boolean;
}

export function normalizeFranchiseId(id: string | undefined): string | undefined {
  if (!id) return undefined;
  const trimmed = id.trim();
  return /^\d{1,4}$/.test(trimmed) ? trimmed.padStart(4, "0") : trimmed || undefined;
}

/** Treat empty strings and unfilled bundle placeholders as "not set". */
function blank(v: string | undefined): v is undefined {
  return !v || !v.trim() || v.includes("${user_config");
}

function resolveSecret(value: string | undefined): string | undefined {
  if (blank(value)) return undefined;
  if (value.startsWith("env:")) {
    const v = process.env[value.slice(4)];
    return blank(v) ? undefined : v.trim();
  }
  return value.trim();
}

// Use the repository preset only when the caller supplied no league settings.
const PresetSchema = z.object({
  alias: z.string().min(1),
  name: z.string().min(1),
  leagueId: z.string().regex(/^\d+$/),
  history: z.record(z.string().regex(/^\d{4}$/), z.string().regex(/^\d+$/)).default({}),
});
type Preset = z.infer<typeof PresetSchema>;

function leagueFromEnv(preset?: Preset): LeagueConfig | undefined {
  const env = process.env;
  const leagueId = preset?.leagueId ?? env.MFL_LEAGUE_ID;
  if (blank(leagueId)) return undefined;
  const seasonRaw = env.MFL_SEASON;
  const season = !blank(seasonRaw) && /^\d{4}$/.test(seasonRaw.trim()) ? Number(seasonRaw) : currentMflSeason();
  const seasons: Record<string, z.infer<typeof SeasonSchema>> = Object.fromEntries(
    Object.entries(preset?.history ?? {}).map(([year, leagueId]) => [year, { leagueId }]),
  );
  seasons[String(season)] = { ...seasons[String(season)], apiKey: blank(env.MFL_API_KEY) ? undefined : env.MFL_API_KEY };
  if (!blank(env.MFL_PREVIOUS_SEASON_API_KEY)) {
    seasons[String(season - 1)] = { ...seasons[String(season - 1)], apiKey: env.MFL_PREVIOUS_SEASON_API_KEY };
  }
  for (const [k, v] of Object.entries(env)) {
    const m = /^MFL_API_KEY_(\d{4})$/.exec(k);
    if (m && !blank(v)) seasons[m[1]] = { ...(seasons[m[1]] ?? {}), apiKey: v };
  }
  return LeagueSchema.parse({
    alias: blank(env.MFL_LEAGUE_ALIAS) ? (preset?.alias ?? "default") : env.MFL_LEAGUE_ALIAS,
    name: preset?.name,
    leagueId: leagueId.trim(),
    franchiseId: blank(env.MFL_FRANCHISE_ID) ? undefined : env.MFL_FRANCHISE_ID,
    defaultSeason: season,
    seasons,
  });
}

function parseConfig(raw: string, label: string): ConfigFile {
  try {
    return ConfigFileSchema.parse(JSON.parse(raw));
  } catch (err) {
    const detail = err instanceof z.ZodError ? z.prettifyError(err) : err instanceof Error ? err.message : String(err);
    throw new Error(`${label} is invalid: ${detail}`);
  }
}

export function configFilePath(): string {
  return blank(process.env.MFL_CONFIG) ? DEFAULT_CONFIG_PATH : process.env.MFL_CONFIG!.trim();
}

export function loadConfig(): AppConfig {
  const sources: string[] = [];
  const byAlias = new Map<string, LeagueConfig>();
  let settings: Omit<ConfigFile, "leagues"> = {};

  const filePath = configFilePath();
  if (fs.existsSync(filePath)) {
    const file = parseConfig(fs.readFileSync(filePath, "utf8"), `Config file ${filePath}`);
    for (const l of file.leagues) byAlias.set(l.alias.toLowerCase(), l);
    const { leagues: _ignored, ...rest } = file;
    settings = rest;
    sources.push(filePath);
  } else if (!blank(process.env.MFL_CONFIG)) {
    throw new Error(`MFL_CONFIG points to ${filePath}, but that file does not exist.`);
  }

  if (!blank(process.env.MFL_CONFIG_JSON)) {
    const inline = parseConfig(process.env.MFL_CONFIG_JSON, "MFL_CONFIG_JSON");
    for (const l of inline.leagues) byAlias.set(l.alias.toLowerCase(), l);
    const { leagues: _ignored, ...rest } = inline;
    settings = { ...settings, ...rest };
    sources.push("MFL_CONFIG_JSON");
  }

  let envLeague = leagueFromEnv();
  if (!envLeague && !byAlias.size) {
    // Resolve relative to this module, independent of the MCP client's working directory.
    const raw = fs.readFileSync(new URL("../config/league.json", import.meta.url), "utf8");
    envLeague = leagueFromEnv(PresetSchema.parse(JSON.parse(raw)));
    sources.push("config/league.json");
  }
  if (envLeague) {
    byAlias.set(envLeague.alias.toLowerCase(), envLeague);
    if (!sources.includes("config/league.json")) sources.push("environment variables");
  }

  return {
    defaultLeague: settings.defaultLeague ?? envLeague?.alias,
    userAgent: settings.userAgent ?? (blank(process.env.MFL_USER_AGENT) ? DEFAULT_USER_AGENT : process.env.MFL_USER_AGENT),
    cacheDir: settings.cacheDir ?? (blank(process.env.MFL_CACHE_DIR) ? undefined : process.env.MFL_CACHE_DIR),
    leagues: [...byAlias.values()],
    sources,
  };
}

function latestSeason(league: LeagueConfig): number | undefined {
  return Object.keys(league.seasons)
    .map(Number)
    .sort((a, b) => b - a)[0];
}

function defaultLeagueConfig(cfg: AppConfig): LeagueConfig | undefined {
  const wanted = (cfg.defaultLeague ?? "").toLowerCase();
  return cfg.leagues.find((l) => l.alias.toLowerCase() === wanted) ?? cfg.leagues[0];
}

/**
 * Turn the optional `league` and `season` tool arguments into a concrete target.
 * `league` may be a configured alias, a configured league name, or a raw MFL league ID.
 */
export function resolveTarget(cfg: AppConfig, league?: string, season?: number): ResolvedTarget {
  let lc: LeagueConfig | undefined;
  if (league && league.trim()) {
    const q = league.trim().toLowerCase();
    lc = cfg.leagues.find(
      (l) =>
        l.alias.toLowerCase() === q ||
        l.leagueId === q ||
        (l.name ?? "").toLowerCase() === q ||
        Object.values(l.seasons).some((s) => s.leagueId === q),
    );
    if (!lc) {
      if (!/^\d+$/.test(q)) {
        const known = cfg.leagues.map((l) => `"${l.alias}" (${l.leagueId})`).join(", ") || "none";
        throw new Error(
          `Unknown league "${league}". Configured leagues: ${known}. Call mfl_list_leagues, or pass a numeric MFL league ID.`,
        );
      }
      // Unconfigured raw league ID: works for public leagues only.
      return { alias: q, leagueId: q, season: season ?? currentMflSeason(), configured: false };
    }
  } else {
    lc = defaultLeagueConfig(cfg);
    if (!lc) {
      throw new Error(
        "No MFL league is configured yet. Run `node dist/index.js setup` to create ~/.mfl-mcp/config.json, " +
          "or pass a numeric league ID in the `league` argument (works for public leagues only).",
      );
    }
  }

  const yr = season ?? lc.defaultSeason ?? latestSeason(lc) ?? currentMflSeason();
  const s = lc.seasons[String(yr)] ?? {};
  return {
    alias: lc.alias,
    name: lc.name,
    leagueId: s.leagueId ?? lc.leagueId,
    season: yr,
    apiKey: resolveSecret(s.apiKey),
    franchiseId: normalizeFranchiseId(s.franchiseId ?? lc.franchiseId),
    configured: true,
  };
}

/** Safe description of the configuration. Never includes API keys. */
export function describeConfig(cfg: AppConfig): Array<Record<string, unknown>> {
  const def = defaultLeagueConfig(cfg);
  return cfg.leagues.map((l) => ({
    alias: l.alias,
    name: l.name ?? null,
    leagueId: l.leagueId,
    franchiseId: normalizeFranchiseId(l.franchiseId) ?? null,
    isDefault: l === def,
    defaultSeason: l.defaultSeason ?? latestSeason(l) ?? currentMflSeason(),
    seasons: Object.entries(l.seasons)
      .sort(([a], [b]) => Number(b) - Number(a))
      .map(([year, s]) => ({
        season: Number(year),
        leagueId: s.leagueId ?? l.leagueId,
        franchiseId: normalizeFranchiseId(s.franchiseId ?? l.franchiseId) ?? null,
        hasApiKey: Boolean(resolveSecret(s.apiKey)),
      })),
  }));
}
