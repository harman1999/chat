import Redis from "ioredis";
import { Pool } from "pg";

/**
 * Runs once before the integration suite.
 *
 * Refuses to run unless the runner started it (`npm run test:integration`, or the CI
 * job), because the default database in this repository is the development one and
 * these tests create and delete people. Then makes sure the schema exists and the
 * throwaway workspace and its owner are there.
 */
export default async function setup() {
  if (process.env.HELIX_TEST_RUN !== "1") {
    throw new Error(
      "The integration tests must be started with `npm run test:integration` (or the CI job). " +
        "They create and delete accounts, and are only safe against the throwaway database that starts.",
    );
  }
  const databaseUrl = process.env.DATABASE_URL;
  const redisUrl = process.env.REDIS_URL;
  if (!databaseUrl || !redisUrl) throw new Error("DATABASE_URL and REDIS_URL must be set by the runner.");
  if (/:5434\//.test(databaseUrl)) {
    throw new Error("DATABASE_URL points at the development database (:5434). Refusing to run the tests against it.");
  }

  const { migrate } = await import("../../server/db/migrate");
  await migrate(databaseUrl);

  const pool = new Pool({ connectionString: databaseUrl });
  try {
    const { rows } = await pool.query<{ n: string; owner: string }>(
      `SELECT (SELECT count(*) FROM users) AS n, (SELECT count(*) FROM users WHERE email = $1) AS owner`,
      ["owner@test.helix.invalid"],
    );
    if (Number(rows[0].n) > 0 && Number(rows[0].owner) === 0) {
      throw new Error("This database already holds people who are not the test owner. Use an empty one.");
    }
    if (Number(rows[0].n) === 0) {
      const { createFirstWorkspace } = await import("../../server/lib/bootstrap");
      const made = await createFirstWorkspace({
        workspaceName: "Helix Test",
        email: "owner@test.helix.invalid",
        fullName: "Test Owner",
        password: "owner-test-password-1",
      });
      if (!made.ok) throw new Error(`Could not create the test workspace: ${made.reason}`);
    }
  } finally {
    await pool.end();
    // The server code used above keeps its own connections open; close them so the
    // test process can exit.
    await (await import("../../server/db/client")).pool.end();
    await (await import("../../server/lib/redis")).redis.quit();
  }

  // Counters from an earlier run would lock accounts or refuse sign-ins.
  const redis = new Redis(redisUrl);
  try {
    const keys = await redis.keys("ratelimit:*");
    if (keys.length) await redis.del(...keys);
  } finally {
    await redis.quit();
  }

  const teardowns: (() => Promise<void>)[] = [];

  // The app under test scans uploads with a scanner at CLAMAV_HOST:CLAMAV_PORT; here that is a
  // stand-in that speaks clamd's protocol (see fake-clamd.ts), alive for the whole run.
  if (process.env.CLAMAV_HOST) {
    const { startFakeClamd } = await import("./fake-clamd");
    const scanner = await startFakeClamd(Number(process.env.CLAMAV_PORT), process.env.CLAMAV_HOST);
    teardowns.push(() => new Promise<void>((resolve) => scanner.close(() => resolve())));
  }

  // Inline translation calls DEEPL_API_URL; here that is a stand-in with the same request and
  // response shape (see fake-deepl.ts), so the feature is tested without a real provider.
  if (process.env.DEEPL_API_URL) {
    const { startFakeDeepl } = await import("./fake-deepl");
    const url = new URL(process.env.DEEPL_API_URL);
    const translator = await startFakeDeepl(Number(url.port), url.hostname);
    teardowns.push(() => new Promise<void>((resolve) => translator.close(() => resolve())));
  }

  if (teardowns.length) return () => Promise.all(teardowns.map((teardown) => teardown())).then(() => undefined);
}
