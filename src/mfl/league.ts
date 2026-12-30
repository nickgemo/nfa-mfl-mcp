import type { ResolvedTarget } from "../config.js";
import { normalizeFranchiseId } from "../config.js";
import { MflClient, MflError } from "./client.js";
import { dig, nameMatches, num, text, toArray } from "./normalize.js";

export interface Franchise {
  id: string;
  name: string;
  ownerName?: string;
  division?: string;
  abbrev?: string;
}

export interface LeagueInfo {
  id: string;
  name: string;
  season: number;
  baseUrl?: string;
  franchises: Franchise[];
  divisions: Array<{ id: string; name: string }>;
  rosterSize?: number;
  taxiSquad?: number;
  injuredReserve?: number;
  startWeek?: number;
  endWeek?: number;
  lastRegularSeasonWeek?: number;
  starters?: { count?: number; positions: Array<{ name: string; limit: string }> };
  usesSalaries: boolean;
  usesContractYear: boolean;
  bestLineup: boolean;
  raw: Record<string, unknown>;
}

const LEAGUE_TTL_MS = 10 * 60 * 1000;

export class LeagueCache {
  private readonly cache = new Map<string, { at: number; info: LeagueInfo }>();

  constructor(private readonly client: MflClient) {}

  async get(target: ResolvedTarget): Promise<LeagueInfo> {
    const key = `${target.season}:${target.leagueId}`;
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < LEAGUE_TTL_MS) return hit.info;
    const raw = await this.client.league(target, "league");
    const info = parseLeague(raw, target.season);
    this.cache.set(key, { at: Date.now(), info });
    return info;
  }
}

function parseLeague(raw: Record<string, unknown>, season: number): LeagueInfo {
  const l = (dig(raw, "league") ?? {}) as Record<string, unknown>;
  const franchises = toArray<Record<string, unknown>>(dig(l, "franchises", "franchise")).map((f) => ({
    id: text(f.id) ?? "",
    name: text(f.name) ?? `Franchise ${text(f.id)}`,
    ownerName: text(f.owner_name),
    division: text(f.division),
    abbrev: text(f.abbrev),
  }));
  const divisions = toArray<Record<string, unknown>>(dig(l, "divisions", "division")).map((d) => ({
    id: text(d.id) ?? "",
    name: text(d.name) ?? `Division ${text(d.id)}`,
  }));
  const starters = dig(l, "starters") as Record<string, unknown> | undefined;
  return {
    id: text(l.id) ?? "",
    name: text(l.name) ?? "Unnamed league",
    season,
    baseUrl: text(l.baseURL),
    franchises,
    divisions,
    rosterSize: num(l.rosterSize),
    taxiSquad: num(l.taxiSquad),
    injuredReserve: num(l.injuredReserve),
    startWeek: num(l.startWeek),
    endWeek: num(l.endWeek),
    lastRegularSeasonWeek: num(l.lastRegularSeasonWeek),
    starters: starters
      ? {
          count: num(starters.count),
          positions: toArray<Record<string, unknown>>(starters.position).map((p) => ({
            name: text(p.name) ?? "?",
            limit: text(p.limit) ?? "?",
          })),
        }
      : undefined,
    usesSalaries: text(l.usesSalaries) === "1",
    usesContractYear: text(l.usesContractYear) === "1",
    bestLineup: text(l.bestLineup) === "Yes",
    raw: l,
  };
}

/**
 * Resolve a franchise argument:
 *   undefined / "mine" -> the configured franchise for this league+season
 *   "all"              -> null (meaning every franchise)
 *   "7" / "0007"       -> that franchise ID
 *   "Team Name"        -> matched against franchise names and owner names
 */
export function resolveFranchise(
  arg: string | undefined,
  target: ResolvedTarget,
  league: LeagueInfo,
  defaultWhenMissing: "mine" | "all",
): Franchise | null {
  const raw = (arg ?? defaultWhenMissing).trim();
  const lower = raw.toLowerCase();
  if (lower === "all") return null;
  if (lower === "mine" || lower === "me" || lower === "my team") {
    if (!target.franchiseId) {
      throw new MflError(
        `No franchiseId is configured for league "${target.alias}", so "mine" is ambiguous.`,
        `Pass a franchise ID or team name, set MFL_FRANCHISE_ID, or request all teams where supported. Teams: ${franchiseList(league)}`,
      );
    }
    return findById(target.franchiseId, league);
  }
  const asId = normalizeFranchiseId(raw);
  if (asId && /^\d{4}$/.test(asId)) return findById(asId, league);

  const matches = league.franchises.filter(
    (f) => nameMatches(f.name, raw) || (f.ownerName ? nameMatches(f.ownerName, raw) : false),
  );
  if (matches.length === 1) return matches[0];
  if (matches.length > 1) {
    throw new MflError(
      `"${raw}" matches more than one team: ${matches.map((f) => `${f.name} (${f.id})`).join(", ")}.`,
      "Use the franchise ID instead.",
    );
  }
  throw new MflError(`No team matches "${raw}".`, `Teams in this league: ${franchiseList(league)}`);
}

function findById(id: string, league: LeagueInfo): Franchise {
  const f = league.franchises.find((x) => x.id === id);
  if (!f) {
    throw new MflError(`Franchise ${id} is not in league ${league.id} (${league.season}).`, `Teams: ${franchiseList(league)}`);
  }
  return f;
}

export function franchiseList(league: LeagueInfo): string {
  return league.franchises.map((f) => `${f.id} ${f.name}`).join("; ");
}

export function franchiseName(league: LeagueInfo, id: string | undefined): string {
  if (!id) return "Unknown";
  if (id === "FA") return "Free agent";
  return league.franchises.find((f) => f.id === id)?.name ?? `Franchise ${id}`;
}

/** Division display name for a franchise, or undefined if the league has no divisions. */
export function divisionName(league: LeagueInfo, divisionId: string | undefined): string | undefined {
  if (divisionId === undefined) return undefined;
  return league.divisions.find((d) => d.id === divisionId)?.name ?? `Division ${divisionId}`;
}
