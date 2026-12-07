import { query } from "../db/client";
import { lookupPeople } from "../lib/ldap";
import { redis } from "../lib/redis";
import { revokeAllSessions } from "../lib/session-store";
import { ldapRepo } from "../repo/ldap";

/**
 * Signs out people who have left the directory.
 *
 * Someone whose password lives in the directory is only checked against it when they sign in, so
 * without this they would stay signed in until their session ran out (the directory session length,
 * 24 hours by default). Here, every LDAP_SYNC_MINUTES (default 60), each person who is signed in and
 * managed by a directory is looked up in it; if the directory answers and they are not there (or
 * their name now belongs to someone else's address), their sessions end. They cannot sign in again
 * either, because the directory no longer vouches for them.
 *
 * Careful, because getting it wrong signs people out:
 *  - it concludes nothing if the directory cannot be reached, the service account is refused, or the
 *    search base is not readable;
 *  - the owner and anyone without a live session are never touched;
 *  - if many of the people looked up are "missing" at once it is treated as a wrong filter or base,
 *    not a mass departure: nobody is signed out, and it says so in the log (see `looksLikeAMistake`).
 * It only ends sessions: accounts, messages and files are not touched (deactivate people from the
 * directory with SCIM, or in Administration).
 */

const LOCK_KEY = "helix:jobs:directory-sync";
const MAX_LOOKUPS_PER_DIRECTORY = 1_000;

/** Whether this many missing out of this many looked up is more likely a bad setting than real departures. */
export function looksLikeAMistake(checked: number, missing: number): boolean {
  return missing >= 5 && missing / checked > 0.25;
}

export interface DirectorySyncResult {
  checked: number;
  signedOut: number;
  skipped: string[];
}

export async function runDirectorySync(onlyWorkspaceIds?: string[]): Promise<DirectorySyncResult> {
  const result: DirectorySyncResult = { checked: 0, signedOut: 0, skipped: [] };
  for (const directory of await ldapRepo.allActive(onlyWorkspaceIds)) {
    const people = await query<{ id: string; email: string }>(
      `SELECT DISTINCT u.id, u.email FROM users u
         JOIN sessions s ON s.user_id = u.id AND s.expires_at > now()
         LEFT JOIN roles r ON r.id = u.role_id AND r.workspace_id = u.workspace_id
        WHERE u.workspace_id = $1 AND u.auth_source = 'ldap' AND u.account_status <> 'deactivated'
          AND COALESCE(r.kind, '') <> 'owner'
        LIMIT $2`,
      [directory.workspaceId, MAX_LOOKUPS_PER_DIRECTORY],
    );
    if (people.length === 0) continue;

    let entries: Awaited<ReturnType<typeof lookupPeople>>;
    try {
      entries = await lookupPeople(directory.config, people.map((person) => person.email));
    } catch (error) {
      result.skipped.push(`${directory.workspaceId}: ${error instanceof Error ? error.message : String(error)}`);
      continue;
    }
    // Looked up by the address they sign in with; the directory's own address for that name must be theirs.
    const gone = people.filter((person) => {
      if (!entries.has(person.email)) return false; // ambiguous: unknown, not gone
      const entry = entries.get(person.email);
      return !entry || entry.email !== person.email.toLowerCase();
    });
    result.checked += people.length;
    if (looksLikeAMistake(people.length, gone.length)) {
      result.skipped.push(`${directory.workspaceId}: ${gone.length} of ${people.length} people were not found in the directory; that looks like a wrong search base or filter, so nobody was signed out`);
      continue;
    }
    for (const person of gone) {
      if ((await revokeAllSessions(person.id)) === 0) continue;
      result.signedOut += 1;
      await query(
        `INSERT INTO audit_log (id, workspace_id, actor_id, action, category, severity, target)
         VALUES ($1,$2,$3,'ldap.signed_out_removed','auth','warning',$4)`,
        [`audit_${crypto.randomUUID()}`, directory.workspaceId, person.id, `${person.email} is no longer in the directory`],
      );
    }
  }
  return result;
}

/** Runs the check now and then every LDAP_SYNC_MINUTES, for as long as the process lives (one process at a time, by lock). */
export function startDirectorySyncJob(): () => void {
  if (process.env.LDAP_SYNC === "off") return () => undefined; // the tests run it by hand, at the moment they choose
  const minutes = Math.max(1, Number(process.env.LDAP_SYNC_MINUTES) || 60);
  const tick = async () => {
    try {
      const locked = await redis.set(LOCK_KEY, "1", "EX", Math.max(60, minutes * 60 - 30), "NX");
      if (!locked) return;
      const result = await runDirectorySync();
      if (result.signedOut > 0) console.log(`[jobs] directory check signed out ${result.signedOut} of ${result.checked} people who are no longer in the directory`);
      for (const note of result.skipped) console.error(`[jobs] directory check: ${note}`);
    } catch (error) {
      console.error("[jobs] directory check failed", error);
    }
  };
  const first = setTimeout(() => void tick(), 60_000); // not at the very start: let the app settle
  const timer = setInterval(() => void tick(), minutes * 60_000);
  first.unref();
  timer.unref();
  return () => {
    clearTimeout(first);
    clearInterval(timer);
  };
}
