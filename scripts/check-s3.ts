/**
 * Tries the S3 settings in .env against the real bucket: writes a small object, reads it back, checks
 * it, deletes it. Changes nothing that stays behind.
 *
 *   npm run check-s3
 */
import { config } from "dotenv";
import { randomBytes } from "node:crypto";

// The settings are read when the app's modules load, so the files are read first and the modules loaded
// after (a static import would be evaluated before this runs). A variable already set is not overridden.
config({ path: ".env.local", quiet: true });
config({ path: ".env", quiet: true });

async function main() {
  const { env } = await import("../server/env");
  const { createS3Storage } = await import("../server/lib/s3");
  const s3 = env.s3;
  if (!s3) throw new Error("S3_BUCKET is not set in .env (it may be commented out).");
  if (!s3.accessKeyId || !s3.secretAccessKey) throw new Error("S3_ACCESS_KEY_ID or S3_SECRET_ACCESS_KEY is empty.");
  console.log(`bucket ${s3.bucket}, region ${s3.region}${s3.endpoint ? `, endpoint ${s3.endpoint}` : ""}, key ${s3.accessKeyId.slice(0, 4)}…`);

  const store = createS3Storage(s3);
  const key = `healthcheck/${Date.now()}-${randomBytes(4).toString("hex")}.txt`;
  const data = Buffer.from(`helix check ${new Date().toISOString()}`);
  const step = async (what: string, fn: () => Promise<unknown>) => {
    try {
      await fn();
      console.log(`ok   ${what}`);
    } catch (error) {
      console.log(`FAIL ${what}: ${String(error).replace(/^Error: /, "")}`);
      await store.remove(key).catch(() => undefined);
      process.exit(1);
    }
  };
  await step("write", () => store.put(key, data));
  await step("exists", async () => { if (!(await store.exists(key))) throw new Error("written but not found"); });
  await step("read back", async () => { if (!(await store.get(key)).equals(data)) throw new Error("contents differ"); });
  await step("delete", () => store.remove(key));
  await step("gone", async () => { if (await store.exists(key)) throw new Error("still there after delete"); });
  console.log("S3 works.");
}

main().catch((error) => { console.log(`FAIL ${String(error).replace(/^Error: /, "")}`); process.exit(1); });
