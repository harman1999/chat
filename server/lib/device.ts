import { createHash } from "node:crypto";
import { query, queryOne } from "../db/client";

/** "Chrome on Windows" and a stable fingerprint of it, from a User-Agent string. */
export function describeDevice(userAgent: string): { label: string; fingerprint: string } {
  const ua = userAgent || "";
  const browser =
    /Edg\//.test(ua) ? "Edge"
    : /OPR\/|Opera/.test(ua) ? "Opera"
    : /Firefox\//.test(ua) ? "Firefox"
    : /Chrome\/|CriOS\//.test(ua) ? "Chrome"
    : /Safari\//.test(ua) ? "Safari"
    : "an unknown browser";
  const os =
    /Windows/.test(ua) ? "Windows"
    : /Android/.test(ua) ? "Android"
    : /iPhone|iPad|iPod/.test(ua) ? "iOS"
    : /Mac OS X|Macintosh/.test(ua) ? "macOS"
    : /CrOS/.test(ua) ? "ChromeOS"
    : /Linux|X11/.test(ua) ? "Linux"
    : "an unknown system";
  return {
    label: `${browser} on ${os}`,
    fingerprint: createHash("sha256").update(`${browser}|${os}`).digest("hex").slice(0, 32),
  };
}

/**
 * Notes a sign-in from this device. `first`: the account had none recorded yet
 * (recorded quietly); `new`: it had others, and this one is not among them.
 */
export async function recordDevice(userId: string, userAgent: string): Promise<{ status: "first" | "new" | "known"; label: string }> {
  const { label, fingerprint } = describeDevice(userAgent);
  const before = await queryOne<{ n: string }>(`SELECT count(*) AS n FROM user_devices WHERE user_id = $1`, [userId]);
  const rows = await query<{ inserted: boolean }>(
    `INSERT INTO user_devices (user_id, fingerprint, label) VALUES ($1,$2,$3)
     ON CONFLICT (user_id, fingerprint) DO UPDATE SET last_seen = now()
     RETURNING (xmax = 0) AS inserted`,
    [userId, fingerprint, label],
  );
  if (!rows[0]?.inserted) return { status: "known", label };
  return { status: Number(before?.n ?? 0) === 0 ? "first" : "new", label };
}
