/**
 * Thin, read-only client for the MyFantasyLeague export API.
 *
 * URL shape: https://{host}/{season}/export?TYPE={type}&L={leagueId}&APIKEY={key}&JSON=1&...
 *
 * - League requests are first sent to api.myfantasyleague.com; MFL redirects to the
 *   league's numbered server (www4x...). The final host is cached per league+season.
 * - Requests are serialized with a small gap, because MFL throttles heavy callers.
 * - This client can only call /export. It never calls /import.
 */
import type { AppConfig, ResolvedTarget } from "../config.js";
import { MFL_API_HOST, MIN_REQUEST_INTERVAL_MS, REQUEST_TIMEOUT_MS } from "../constants.js";
import { text } from "./normalize.js";

export type Params = Record<string, string | number | boolean | undefined | null>;

export class MflError extends Error {
  constructor(
    message: string,
    public readonly hint?: string,
  ) {
    super(message);
    this.name = "MflError";
  }
}

export class MflClient {
  private readonly hosts = new Map<string, string>();
  private queue: Promise<unknown> = Promise.resolve();
  private lastRequestAt = 0;

  constructor(private readonly cfg: AppConfig) {}

  /** Export a league-scoped TYPE for a resolved league/season. */
  async league<T = Record<string, unknown>>(target: ResolvedTarget, type: string, params: Params = {}): Promise<T> {
    const key = `${target.season}:${target.leagueId}`;
    const host = this.hosts.get(key) ?? MFL_API_HOST;
    const { data, finalHost } = await this.request<T>(host, target.season, type, {
      ...params,
      L: target.leagueId,
      APIKEY: target.apiKey,
    }, target);
    if (finalHost && finalHost !== MFL_API_HOST) this.hosts.set(key, finalHost);
    return data;
  }

  /** Export a TYPE that is not league-specific (players, injuries, NFL schedule...). */
  async global<T = Record<string, unknown>>(season: number, type: string, params: Params = {}): Promise<T> {
    const { data } = await this.request<T>(MFL_API_HOST, season, type, params);
    return data;
  }

  private throttle<R>(fn: () => Promise<R>): Promise<R> {
    const run = async (): Promise<R> => {
      const wait = this.lastRequestAt + MIN_REQUEST_INTERVAL_MS - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      try {
        return await fn();
      } finally {
        this.lastRequestAt = Date.now();
      }
    };
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => undefined);
    return p;
  }

  private async request<T>(
    host: string,
    season: number,
    type: string,
    params: Params,
    target?: ResolvedTarget,
  ): Promise<{ data: T; finalHost?: string }> {
    const url = new URL(`https://${host}/${season}/export`);
    url.searchParams.set("TYPE", type);
    for (const [k, v] of Object.entries(params)) {
      if (v === undefined || v === null || v === "") continue;
      url.searchParams.set(k, typeof v === "boolean" ? (v ? "1" : "0") : String(v));
    }
    url.searchParams.set("JSON", "1");

    return this.throttle(async () => {
      let res: Response;
      try {
        res = await fetch(url, {
          headers: { "User-Agent": this.cfg.userAgent, Accept: "application/json" },
          redirect: "follow",
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
      } catch (err) {
        const timedOut = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
        throw new MflError(
          timedOut ? "MFL did not respond in time." : `Could not reach MyFantasyLeague (${(err as Error).message}).`,
          "MFL may be busy (game days are the worst). Wait a minute and try again.",
        );
      }

      const finalHost = safeHost(res.url);
      const body = await res.text();

      if (res.status === 429 || res.status === 503) {
        throw new MflError(
          `MFL is temporarily unavailable or rate-limiting requests (HTTP ${res.status}).`,
          "Wait a minute before retrying, and prefer fewer, broader calls.",
        );
      }
      if (!res.ok) {
        throw new MflError(`MFL returned HTTP ${res.status} for TYPE=${type}.`, describeTarget(target));
      }

      let json: Record<string, unknown>;
      try {
        json = JSON.parse(body) as Record<string, unknown>;
      } catch {
        if (/login|password/i.test(body)) {
          throw new MflError(
            "MFL asked for a login instead of returning data. This league is private.",
            apiKeyHint(target),
          );
        }
        throw new MflError(`MFL returned something that was not JSON for TYPE=${type}.`, describeTarget(target));
      }

      const errNode = json.error;
      if (errNode !== undefined) {
        const msg = text(errNode) ?? JSON.stringify(errNode);
        const privateLeague = /api ?key|private|not allowed|permission|login|cookie|access/i.test(msg);
        const badType = /request type|invalid type|unknown type/i.test(msg);
        const hint = privateLeague
          ? apiKeyHint(target)
          : badType
            ? "Check the TYPE spelling (case-sensitive) against MFL's Developer's API page."
            : describeTarget(target);
        throw new MflError(`MFL error for TYPE=${type}: ${msg}`, hint);
      }
      return { data: json as T, finalHost };
    });
  }
}

function safeHost(u: string): string | undefined {
  try {
    const url = new URL(u);
    return url.protocol === "https:" && /^(?:api|www[0-9]*)\.myfantasyleague\.com$/.test(url.host) ? url.host : undefined;
  } catch {
    return undefined;
  }
}

function describeTarget(t?: ResolvedTarget): string | undefined {
  if (!t) return undefined;
  return `Check that league ${t.leagueId} exists for the ${t.season} season (league IDs can change between seasons).`;
}

function apiKeyHint(t?: ResolvedTarget): string {
  if (!t) return "This data requires an MFL API key.";
  if (!t.configured) {
    return `League ${t.leagueId} is not in your config. Add it with its ${t.season} API key (run \`node dist/index.js setup\`).`;
  }
  if (!t.apiKey) {
    return `No API key is configured for league "${t.alias}" in the ${t.season} season. Each season has its own key: log in to MFL, open the league's Help > Developer's API page for ${t.season}, copy the APIKEY, and add it under seasons."${t.season}".apiKey.`;
  }
  return `The ${t.season} API key for league "${t.alias}" was rejected. Keys are per league AND per season; re-copy it from the league's Help > Developer's API page while viewing the ${t.season} season.`;
}
