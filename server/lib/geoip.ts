import { existsSync, statSync } from "node:fs";
import { isIP } from "node:net";
import { MmdbReader, type MmdbValue } from "./mmdb";

/**
 * Where an address is, roughly, from a location database on this machine (DB-IP "City Lite", fetched by
 * `npm run geoip-update`). Nothing is sent anywhere: the lookup reads the file. With no database, or for an
 * address it does not know, the answer is null and nothing about the feature changes. Never throws.
 */
export const geoipPath = () => process.env.GEOIP_DB || "./.geoip/dbip-city-lite.mmdb";

interface Open { reader: MmdbReader; path: string; mtimeMs: number; checkedAt: number }
let open: Open | null = null;
let failedAt = 0;
const RECHECK_MS = 60_000;

/** The open database; reopened when the file was replaced (the monthly update), and not retried for a minute after a failure. */
function database(): MmdbReader | null {
  const path = geoipPath();
  const now = Date.now();
  try {
    if (open && open.path === path && now - open.checkedAt < RECHECK_MS) return open.reader;
    if (!open && now - failedAt < RECHECK_MS) return null;
    if (!existsSync(path)) {
      open?.reader.close();
      open = null;
      failedAt = now;
      return null;
    }
    const mtimeMs = statSync(path).mtimeMs;
    if (open && open.path === path && open.mtimeMs === mtimeMs) {
      open.checkedAt = now;
      return open.reader;
    }
    open?.reader.close();
    open = { reader: new MmdbReader(path), path, mtimeMs, checkedAt: now };
    return open.reader;
  } catch (error) {
    console.error(`[geoip] could not open ${path}: ${String((error as Error)?.message ?? error).slice(0, 160)}`);
    open = null;
    failedAt = now;
    return null;
  }
}

/** Forgets the open database (tests, and after replacing the file by hand). */
export function resetGeoip(): void {
  open?.reader.close();
  open = null;
  failedAt = 0;
}

/** Whether an address could be somewhere on the internet: not this machine, a home or office network, or a reserved range. */
export function isPublicAddress(address: string): boolean {
  let text = address.trim();
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(text);
  if (mapped) text = mapped[1];
  const version = isIP(text);
  if (version === 4) {
    const [a, b] = text.split(".").map(Number);
    if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
    if (a === 169 && b === 254) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && b === 168) return false;
    if (a === 100 && b >= 64 && b <= 127) return false; // shared carrier address space
    return true;
  }
  if (version === 6) {
    const lower = text.toLowerCase();
    if (lower === "::" || lower === "::1") return false;
    const first = parseInt(lower.split(":")[0] || "0", 16);
    if ((first & 0xfe00) === 0xfc00) return false; // fc00::/7 unique local
    if ((first & 0xffc0) === 0xfe80) return false; // fe80::/10 link local
    return true;
  }
  return false;
}

const name = (value: MmdbValue | undefined): string | null => {
  const names = (value as { names?: Record<string, MmdbValue> } | undefined)?.names;
  const english = names?.en;
  return typeof english === "string" && english.trim() ? english.trim() : null;
};

/** "City, Region, Country" from a database record, leaving out what it does not have or repeats; null if it has nothing. */
export function describeLocation(record: MmdbValue | null): string | null {
  if (!record || typeof record !== "object" || Array.isArray(record) || Buffer.isBuffer(record)) return null;
  const data = record as Record<string, MmdbValue>;
  const subdivisions = Array.isArray(data.subdivisions) ? (data.subdivisions as MmdbValue[]) : [];
  const parts = [name(data.city), name(subdivisions[0]), name(data.country)].filter((part): part is string => Boolean(part));
  const unique = parts.filter((part, index) => parts.indexOf(part) === index);
  return unique.length > 0 ? unique.join(", ") : null;
}

/** An approximate place for an address, such as "Mumbai, Maharashtra, India", or null. */
export function locate(address: string | null | undefined): string | null {
  try {
    if (!address || !isPublicAddress(address)) return null;
    const reader = database();
    return reader ? describeLocation(reader.get(address)) : null;
  } catch (error) {
    console.error("[geoip] lookup failed:", String((error as Error)?.message ?? error).slice(0, 160));
    return null;
  }
}
