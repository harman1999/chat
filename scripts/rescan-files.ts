/**
 * Scans files that are already stored for malware (ClamAV), and refuses to serve any it flags.
 *
 *   npm run rescan-files                  look: scan files never scanned, list problems, change nothing
 *   npm run rescan-files -- --apply       record the results; an infected file is no longer served
 *   npm run rescan-files -- --all         scan every file again (new virus signatures know more), not only unscanned ones
 *   npm run rescan-files -- --apply --delete   also remove infected files (bytes and attachment) instead of keeping them blocked
 *
 * In the production container:
 *   docker compose -f docker-compose.prod.yml --env-file .env.production exec web node dist/scripts/rescan-files.mjs [--apply] [--all] [--delete]
 *
 * Needs the scanner (CLAMAV_HOST, see README → Malware scanning). Safe beside a running app and safe to
 * stop and run again: each file is recorded as it is done. A file the scanner could not judge (too large
 * for clamd's StreamMaxLength, scanner error, file missing on disk) is listed and left as it was.
 * Exits 1 if anything was infected, unreadable or could not be scanned.
 */
import { config } from "dotenv";
import { pool, query } from "../server/db/client";
import { scanBuffer, scanConfig } from "../server/lib/scan";
import { storage } from "../server/lib/storage";

config({ path: ".env.local", quiet: true });

interface Row { id: string; name: string; storage_key: string; uploaded_by: string }

async function main() {
  const apply = process.argv.includes("--apply");
  const all = process.argv.includes("--all");
  const remove = process.argv.includes("--delete");
  if (remove && !apply) throw new Error("--delete only works together with --apply.");

  const scanner = scanConfig();
  if (!scanner) throw new Error("No scanner is configured. Set CLAMAV_HOST (and CLAMAV_PORT) first: README → Malware scanning.");

  const total = Number((await query<{ n: string }>(`SELECT count(*) AS n FROM attachments WHERE scan_status IS DISTINCT FROM 'infected' ${all ? "" : "AND scan_status IS NULL"}`))[0].n);
  console.log(`\n  ${total} file(s) to scan${all ? " (everything)" : " (never scanned)"}${apply ? "" : "   — looking only, nothing will be changed"}`);

  let clean = 0, infected = 0, failed = 0, missing = 0, consecutiveFailures = 0, after = "";
  const problems: string[] = [];

  for (;;) {
    const batch = await query<Row>(
      `SELECT id, name, storage_key, uploaded_by FROM attachments
       WHERE id > $1 AND scan_status IS DISTINCT FROM 'infected' ${all ? "" : "AND scan_status IS NULL"}
       ORDER BY id LIMIT 100`,
      [after],
    );
    if (batch.length === 0) break;
    for (const row of batch) {
      after = row.id;
      if (!(await storage.exists(row.storage_key))) {
        // A reservation whose upload never finished has no bytes: nothing to scan, nothing to serve.
        missing++;
        continue;
      }
      const result = await scanBuffer(await storage.get(row.storage_key), scanner);
      if (result.status === "error") {
        failed++;
        consecutiveFailures++;
        problems.push(`could not scan ${row.name} (${row.id}): ${result.reason}`);
        if (consecutiveFailures >= 5) throw new Error(`The scanner failed on 5 files in a row (${result.reason}). Stopping; run again when it is back.`);
        continue;
      }
      consecutiveFailures = 0;
      if (result.status === "clean") {
        clean++;
        if (apply) await pool.query(`UPDATE attachments SET scan_status = 'clean', scanned_at = now(), scan_signature = NULL WHERE id = $1 AND storage_key = $2`, [row.id, row.storage_key]);
        continue;
      }
      infected++;
      problems.push(`INFECTED ${row.name} (${row.id}, uploaded by ${row.uploaded_by}): ${result.signature}`);
      if (!apply) continue;
      if (remove) {
        await storage.remove(row.storage_key);
        await pool.query(`DELETE FROM attachments WHERE id = $1 AND storage_key = $2`, [row.id, row.storage_key]);
      } else {
        await pool.query(`UPDATE attachments SET scan_status = 'infected', scanned_at = now(), scan_signature = $3 WHERE id = $1 AND storage_key = $2`, [row.id, row.storage_key, result.signature]);
      }
    }
    process.stdout.write(`\r  scanned ${clean + infected + failed + missing} / ${total}`);
  }

  console.log(`\n\n  Clean: ${clean}   Infected: ${infected}   Could not scan: ${failed}   No bytes on disk (skipped): ${missing}`);
  for (const line of problems) console.log(`    - ${line}`);
  if (infected > 0) {
    console.log(apply ? (remove ? "\n  Infected files were deleted." : "\n  Infected files are blocked: nobody can download them. Delete them with --apply --delete once you have looked.") : "\n  Nothing changed. Run again with --apply to block them.");
  }
  console.log("");
  if (infected > 0 || failed > 0) process.exitCode = 1;
}

main()
  .catch((error) => {
    console.error("\n  rescan-files failed:", error instanceof Error ? error.message : error, "\n");
    process.exitCode = 1;
  })
  .finally(() => pool.end());
