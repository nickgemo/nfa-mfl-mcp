import os from "node:os";
import path from "node:path";

export const SERVER_NAME = "mfl-mcp-server";
export const SERVER_VERSION = "1.0.0";

/** Shared MFL host for requests that are not league-specific (and for host discovery). */
export const MFL_API_HOST = "api.myfantasyleague.com";

/** Hard cap on text returned to the model, to protect the context window. */
export const CHARACTER_LIMIT = 25_000;

/** Minimum gap between MFL requests. MFL monitors and throttles heavy API use. */
export const MIN_REQUEST_INTERVAL_MS = 350;
export const REQUEST_TIMEOUT_MS = 20_000;

/** How long the (large, slow-changing) player database is cached. */
export const PLAYER_CACHE_TTL_MS = 12 * 60 * 60 * 1000;

export const DEFAULT_CONFIG_DIR = path.join(os.homedir(), ".mfl-mcp");
export const DEFAULT_CONFIG_PATH = path.join(DEFAULT_CONFIG_DIR, "config.json");
export const DEFAULT_CACHE_DIR = path.join(DEFAULT_CONFIG_DIR, "cache");

export const DEFAULT_USER_AGENT = `${SERVER_NAME}/${SERVER_VERSION}`;

/**
 * MFL rolls its league year over around February, so January and February
 * still belong to the previous season.
 */
export function currentMflSeason(now: Date = new Date()): number {
  return now.getMonth() >= 2 ? now.getFullYear() : now.getFullYear() - 1;
}
