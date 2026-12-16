/**
 * Copies files from the local storage directory (STORAGE_DIR) to S3, for the files uploaded before
 * S3_BUCKET was set. Until you run this they still work (reads fall back to the local disk).
 *
 *   npm run migrate-storage                 look: say what would be copied, change nothing
 *   npm run migrate-storage -- --apply      copy what S3 does not have yet
 *   npm run migrate-storage -- --apply --delete-local   also delete each local file once S3 has it
 *
 * Safe to stop and run again: a file already in S3 is skipped.
 */
import { config } from "dotenv";
import { readdir, readFile, unlink } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { env } from "../server/env";
import { createS3Storage } from "../server/lib/s3";

config({ path: ".env.local", quiet: true });

async function* walk(dir: string): AsyncGenerator<string> {
  for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(path);
    else if (entry.isFile()) yield path;
  }
}

async function main() {
  const apply = process.argv.includes("--apply");
  const removeLocal = process.argv.includes("--delete-local");
  if (removeLocal && !apply) throw new Error("--delete-local only works together with --apply.");
  if (!env.s3?.accessKeyId || !env.s3.secretAccessKey) throw new Error("Set S3_BUCKET, S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY first.");

  const s3 = createS3Storage(env.s3);
  const root = resolve(process.cwd(), env.storageDir);
  let copied = 0, skipped = 0, failed = 0;
  for await (const path of walk(root)) {
    const key = relative(root, path).split("\\").join("/");
    try {
      if (await s3.exists(key)) {
        skipped++;
      } else if (!apply) {
        console.log(`would copy ${key}`);
        copied++;
        continue;
      } else {
        await s3.put(key, await readFile(path));
        copied++;
      }
      if (apply && removeLocal && (await s3.exists(key))) await unlink(path);
    } catch (error) {
      failed++;
      console.error(`could not copy ${key}: ${String(error)}`);
    }
  }
  console.log(`${apply ? "copied" : "would copy"} ${copied}, already in S3 ${skipped}, failed ${failed}`);
  process.exit(failed ? 1 : 0);
}

void main();
