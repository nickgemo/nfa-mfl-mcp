/**
 * MFL's JSON is generated from XML, which leads to a few quirks:
 *  - A list with one element comes back as a bare object instead of an array.
 *  - Text nodes can come back as { "$t": "value" }.
 *  - Numbers are strings.
 *  - Player names are "Last, First".
 */

export function toArray<T = Record<string, unknown>>(v: unknown): T[] {
  if (v === undefined || v === null || v === "") return [];
  return (Array.isArray(v) ? v : [v]) as T[];
}

export function text(v: unknown): string | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  if (typeof v === "object" && "$t" in (v as Record<string, unknown>)) {
    return text((v as Record<string, unknown>).$t);
  }
  return undefined;
}

export function num(v: unknown): number | undefined {
  const t = text(v);
  if (t === undefined || t.trim() === "") return undefined;
  const n = Number(t);
  return Number.isFinite(n) ? n : undefined;
}

/** Walk a path like ["rosters", "franchise"] through nested objects. */
export function dig(obj: unknown, ...path: string[]): unknown {
  let cur: unknown = obj;
  for (const p of path) {
    if (cur === null || typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[p];
  }
  return cur;
}

/** "Mahomes, Patrick" -> "Patrick Mahomes". Team defenses ("Chiefs, Kansas City") are left readable. */
export function displayName(mflName: string | undefined): string {
  if (!mflName) return "Unknown player";
  const idx = mflName.indexOf(", ");
  if (idx === -1) return mflName;
  return `${mflName.slice(idx + 2)} ${mflName.slice(0, idx)}`.trim();
}

export function ageFromUnix(birthdate: unknown, now: Date = new Date()): number | undefined {
  const secs = num(birthdate);
  if (secs === undefined || secs <= 0) return undefined;
  const b = new Date(secs * 1000);
  let age = now.getFullYear() - b.getFullYear();
  const m = now.getMonth() - b.getMonth();
  if (m < 0 || (m === 0 && now.getDate() < b.getDate())) age--;
  return age;
}

export function isoFromUnix(ts: unknown): string | undefined {
  const secs = num(ts);
  if (secs === undefined || secs <= 0) return undefined;
  return new Date(secs * 1000).toISOString();
}

/** Loose, case-insensitive, accent-insensitive name match. */
export function nameMatches(haystack: string, needle: string): boolean {
  const norm = (s: string) =>
    s
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9 ]/gi, " ")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase();
  const h = norm(haystack);
  return norm(needle)
    .split(" ")
    .filter(Boolean)
    .every((part) => h.includes(part));
}
