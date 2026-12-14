import { AsyncLocalStorage } from "node:async_hooks";
import { Pool, type QueryResultRow } from "pg";
import { env } from "../env";

/**
 * One pool per process. Next.js hot-reloads modules in development, so the pool
 * is cached on globalThis to avoid leaking a connection pool on every edit.
 */
const globalForPool = globalThis as unknown as { helixPool?: Pool; helixBackgroundPool?: Pool };

export const pool =
  globalForPool.helixPool ??
  new Pool({
    connectionString: env.databaseUrl,
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
  });

/**
 * What happens after a request has been answered (emails, push, outgoing webhooks, workflows, notifications) uses a pool of its
 * own, so a burst of it can never take the connections people's requests are waiting for. It is smaller and more patient: it
 * waits up to 30 seconds for a connection instead of failing after 5, so under load the work is late instead of lost.
 */
const BACKGROUND_CONNECTIONS = Math.max(1, Number(process.env.DB_BACKGROUND_POOL) || 4);
/** Work waiting for a background connection beyond this is dropped (and logged) rather than piling up without end. */
const BACKGROUND_MAX_WAITING = 2_000;

export const backgroundPool =
  globalForPool.helixBackgroundPool ??
  new Pool({
    connectionString: env.databaseUrl,
    max: BACKGROUND_CONNECTIONS,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 30_000,
    application_name: "helix-background",
  });

if (process.env.NODE_ENV !== "production") {
  globalForPool.helixPool = pool;
  globalForPool.helixBackgroundPool = backgroundPool;
}

const backgroundContext = new AsyncLocalStorage<true>();

/**
 * Runs `fn` (and everything it awaits) on the background pool. Used for work started with `void …` after the response
 * is decided: it must not compete with the requests for connections.
 */
export function inBackground<T>(fn: () => T): T {
  return backgroundContext.run(true, fn);
}

function poolNow(): Pool {
  if (!backgroundContext.getStore()) return pool;
  if (backgroundPool.waitingCount >= BACKGROUND_MAX_WAITING) throw new Error("background database work is backed up: dropped");
  return backgroundPool;
}

export async function query<T extends QueryResultRow>(
  text: string,
  params: unknown[] = [],
): Promise<T[]> {
  const result = await poolNow().query<T>(text, params);
  return result.rows;
}

/**
 * The database is too busy to hand out a connection (every one in the pool is in use and the wait ran
 * out), or is restarting or unreachable: a moment of trouble, not a bug. Request handlers answer these
 * with a retryable 503 rather than a 500, so clients back off instead of reporting a failure.
 */
export function isDatabaseBusy(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const { message = "", code = "" } = error as { message?: string; code?: string };
  // pg-pool's own wait timeout; 53300 too many connections, 57P01/57P03 shutting down / starting up
  if (/timeout exceeded when trying to connect|Connection terminated|remaining connection slots|the database system is (starting up|shutting down)/i.test(String(message))) return true;
  return /^(53300|57P01|57P03|ECONNREFUSED|ECONNRESET)$/.test(String(code));
}

/** Returns the first row, or null — the common shape for lookups by id. */
export async function queryOne<T extends QueryResultRow>(
  text: string,
  params: unknown[] = [],
): Promise<T | null> {
  const rows = await query<T>(text, params);
  return rows[0] ?? null;
}

/** Runs `fn` inside a transaction, rolling back on any thrown error. */
export async function transaction<T>(fn: (client: import("pg").PoolClient) => Promise<T>): Promise<T> {
  const client = await poolNow().connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
