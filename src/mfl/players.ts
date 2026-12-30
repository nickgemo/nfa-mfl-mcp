/**
 * The MFL player database (TYPE=players&DETAILS=1) covers every NFL player,
 * including IDP positions. It is large and changes slowly, so it is cached in
 * memory and on disk for PLAYER_CACHE_TTL_MS per season.
 */
import fs from "node:fs";
import path from "node:path";
import { DEFAULT_CACHE_DIR, PLAYER_CACHE_TTL_MS } from "../constants.js";
import type { MflClient } from "./client.js";
import { ageFromUnix, dig, displayName, num, text, toArray } from "./normalize.js";

export interface Player {
  id: string;
  name: string;
  mflName: string;
  position: string;
  team: string;
  age?: number;
  birthdate?: string;
  draftYear?: number;
  draftRound?: number;
  draftPick?: number;
  college?: string;
  height?: string;
  weight?: number;
  jersey?: string;
  status?: string;
}

interface CacheFile {
  fetchedAt: number;
  players: Player[];
}

export class PlayerStore {
  private readonly memory = new Map<number, { fetchedAt: number; byId: Map<string, Player> }>();
  private readonly inflight = new Map<number, Promise<Map<string, Player>>>();
  private readonly cacheDir: string;

  constructor(
    private readonly client: MflClient,
    cacheDir?: string,
  ) {
    this.cacheDir = cacheDir ?? DEFAULT_CACHE_DIR;
  }

  async byId(season: number): Promise<Map<string, Player>> {
    const mem = this.memory.get(season);
    if (mem && Date.now() - mem.fetchedAt < PLAYER_CACHE_TTL_MS) return mem.byId;

    const pending = this.inflight.get(season);
    if (pending) return pending;

    const p = this.load(season).finally(() => this.inflight.delete(season));
    this.inflight.set(season, p);
    return p;
  }

  async lookup(season: number, ids: string[]): Promise<Map<string, Player>> {
    const all = await this.byId(season);
    const out = new Map<string, Player>();
    for (const id of ids) {
      const p = all.get(id);
      if (p) out.set(id, p);
    }
    return out;
  }

  private file(season: number): string {
    return path.join(this.cacheDir, `players-${season}.json`);
  }

  private async load(season: number): Promise<Map<string, Player>> {
    const disk = this.readDisk(season);
    if (disk && Date.now() - disk.fetchedAt < PLAYER_CACHE_TTL_MS) {
      return this.remember(season, disk.fetchedAt, disk.players);
    }
    try {
      const raw = await this.client.global(season, "players", { DETAILS: 1 });
      const players = toArray<Record<string, unknown>>(dig(raw, "players", "player")).map(toPlayer);
      if (players.length === 0) throw new Error("MFL returned an empty player list.");
      const fetchedAt = Date.now();
      this.writeDisk(season, { fetchedAt, players });
      return this.remember(season, fetchedAt, players);
    } catch (err) {
      // Stale cache beats no data at all.
      if (disk) return this.remember(season, disk.fetchedAt, disk.players);
      throw err;
    }
  }

  private remember(season: number, fetchedAt: number, players: Player[]): Map<string, Player> {
    const byId = new Map(players.map((p) => [p.id, p]));
    this.memory.set(season, { fetchedAt, byId });
    return byId;
  }

  private readDisk(season: number): CacheFile | undefined {
    try {
      return JSON.parse(fs.readFileSync(this.file(season), "utf8")) as CacheFile;
    } catch {
      return undefined;
    }
  }

  private writeDisk(season: number, data: CacheFile): void {
    try {
      fs.mkdirSync(this.cacheDir, { recursive: true });
      fs.writeFileSync(this.file(season), JSON.stringify(data));
    } catch {
      // A read-only filesystem (some hosts) just means no disk cache.
    }
  }
}

export function toPlayer(p: Record<string, unknown>): Player {
  const mflName = text(p.name) ?? "";
  return {
    id: text(p.id) ?? "",
    name: displayName(mflName),
    mflName,
    position: text(p.position) ?? "",
    team: text(p.team) ?? "",
    age: ageFromUnix(p.birthdate),
    birthdate: num(p.birthdate) ? new Date(num(p.birthdate)! * 1000).toISOString().slice(0, 10) : undefined,
    draftYear: num(p.draft_year),
    draftRound: num(p.draft_round),
    draftPick: num(p.draft_pick),
    college: text(p.college),
    height: text(p.height),
    weight: num(p.weight),
    jersey: text(p.jersey),
    status: text(p.status),
  };
}

/** Minimal player label for tables: "Patrick Mahomes (QB, KCC)". */
export function playerLabel(p: Player | undefined, id: string): string {
  if (!p) return `Unknown player #${id}`;
  return `${p.name} (${p.position}${p.team ? `, ${p.team}` : ""})`;
}
