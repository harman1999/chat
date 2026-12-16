/**
 * Re-encrypts every stored credential with the current ENCRYPTION_SECRET.
 *
 *   npm run rotate-secrets                 report only: what is encrypted with which key
 *   npm run rotate-secrets -- --apply      re-encrypt what is not on the current key
 *
 * In the production container:
 *   docker compose -f docker-compose.prod.yml --env-file .env.production exec web node dist/scripts/rotate-secrets.mjs [--apply]
 *
 * To rotate the key (README → Rotating ENCRYPTION_SECRET):
 *   1. Put a new secret in ENCRYPTION_SECRET and the OLD one in ENCRYPTION_SECRET_PREVIOUS; restart.
 *   2. Run this with --apply.
 *   3. When it says every value is on the current key, the old secret is no longer needed to
 *      run the app. Keep it for as long as you keep backups from before the rotation: restoring
 *      one needs it.
 *
 * It never changes a value it cannot read (it reports it and exits non-zero), updates each
 * row only if it is still what was read (so it is safe beside a running app), and can be run
 * again at any time.
 */
import { config } from "dotenv";
import { pool, query } from "../server/db/client";
import { env } from "../server/env";
import { createKeyRing } from "../server/lib/secrets";

config({ path: ".env.local", quiet: true });

/** Every place a reversible secret is stored: table, its key column, and the encrypted columns. */
const ENCRYPTED_COLUMNS: { table: string; key: string; columns: string[]; /** Values saved before the column was encrypted (they do not start with "v2.") are plain text, and are encrypted by --apply. */ legacyPlain?: boolean }[] = [
  { table: "user_totp", key: "user_id", columns: ["secret_enc"] },
  { table: "sso_providers", key: "workspace_id", columns: ["client_secret_enc"] },
  { table: "ldap_providers", key: "workspace_id", columns: ["bind_password_enc"] },
  { table: "outgoing_webhooks", key: "id", columns: ["signing_secret"], legacyPlain: true },
  { table: "slash_commands", key: "id", columns: ["signing_secret"], legacyPlain: true },
  { table: "outgoing_oauth_connections", key: "id", columns: ["client_secret_enc", "access_token_enc", "refresh_token_enc"] },
];

async function main() {
  const apply = process.argv.includes("--apply");
  const ring = createKeyRing(env.encryptionSecret, env.encryptionSecretsPrevious);
  console.log(`\n  Current key: ${ring.currentId}   Previous keys configured: ${env.encryptionSecretsPrevious.length}`);

  let current = 0, rotated = 0, stale = 0, unreadable = 0;
  const unreadableWhere: string[] = [];

  for (const { table, key, columns, legacyPlain } of ENCRYPTED_COLUMNS) {
    const rows = await query<Record<string, string | null>>(`SELECT ${key}, ${columns.join(", ")} FROM ${table}`);
    for (const row of rows) {
      for (const column of columns) {
        const stored = row[column];
        if (!stored) continue;
        if (legacyPlain && !stored.startsWith("v2.")) {
          // Plain text from before the column was encrypted.
          if (!apply) {
            stale++;
            continue;
          }
          const result = await pool.query(`UPDATE ${table} SET ${column} = $1 WHERE ${key} = $2 AND ${column} = $3`, [ring.encrypt(stored), row[key], stored]);
          if (result.rowCount) rotated++;
          else stale++;
          continue;
        }
        const found = ring.keyFor(stored);
        if (!found) {
          unreadable++;
          unreadableWhere.push(`${table}.${column} (${key}=${row[key]})`);
          continue;
        }
        if (found.isCurrent) {
          current++;
          continue;
        }
        if (!apply) {
          stale++;
          continue;
        }
        const next = ring.encrypt(ring.decrypt(stored));
        // Only if nobody changed it since it was read.
        const result = await pool.query(`UPDATE ${table} SET ${column} = $1 WHERE ${key} = $2 AND ${column} = $3`, [next, row[key], stored]);
        if (result.rowCount) rotated++;
        else stale++; // changed meanwhile: run again
      }
    }
  }

  console.log(`  On the current key: ${current}${apply ? `   Re-encrypted now: ${rotated}` : `   Needing re-encryption: ${stale}`}${apply && stale ? `   Changed while running (run again): ${stale}` : ""}`);
  if (unreadable) {
    console.log(`\n  ${unreadable} value(s) cannot be read with any configured key — NOT touched:`);
    for (const where of unreadableWhere) console.log(`    - ${where}`);
    console.log("  Put the secret they were encrypted with into ENCRYPTION_SECRET_PREVIOUS and run this again.\n");
    process.exitCode = 1;
  } else if (!apply && stale > 0) {
    console.log("\n  Nothing changed. Run again with --apply to re-encrypt.\n");
  } else if (stale === 0) {
    console.log("\n  Everything stored is on the current key. The old secret is no longer needed to run the app\n  (keep it for as long as you keep backups from before the rotation).\n");
  }
}

main()
  .catch((error) => {
    console.error("\n  rotate-secrets failed:", error instanceof Error ? error.message : error, "\n");
    process.exitCode = 1;
  })
  .finally(() => pool.end());
