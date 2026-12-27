import { NextResponse } from "next/server";
import { LimitError } from "./limits";
import { env } from "../env";
import type { ZodType } from "zod";
import { laneFor, type LaneName } from "./admission";
import { BusyError } from "./busy";
import { clientIpFromHeaders } from "./client-ip";
import { log, requestLogging, safePath } from "./log";
import { increment, logThrottled } from "./metrics";
import { isDatabaseBusy } from "../db/client";
import { isRedisUnavailable } from "./redis";
import { consume, DEFAULT_RULE, type RateLimitRule } from "./rate-limit";
import { discardBody, readBytes } from "./body";
import { oauthScopesOf, scopeAllowsWriting, scopesAllowReading } from "./oauth-scope";
import { ForbiddenError, UnauthorizedError } from "./session";

// Re-exported: callers have always imported these from here.
export { discardBody, readBytes };

export function json<T>(data: T, init?: ResponseInit) {
  return NextResponse.json(data, init);
}

export function noContent() {
  return new NextResponse(null, { status: 204 });
}

export function problem(
  status: number,
  code: string,
  message: string,
  headers?: Record<string, string>,
) {
  return NextResponse.json({ code, message, status }, { status, headers });
}

export interface HandlerOptions {
  /** Overrides the default allowance; pass `false` to opt out entirely. */
  rateLimit?: RateLimitRule | false;
  /**
   * Accept state-changing requests from other origins. Only for endpoints that
   * other servers call by design (webhook receivers, the OAuth token endpoint),
   * which authenticate by a secret in the request rather than by cookie.
   */
  allowCrossOrigin?: boolean;
  /** Runs this route in a lane (see admission.ts): only a few at a time per process, the rest wait their turn. For reads that hit the database hard. */
  lane?: LaneName;
}

const READ_ONLY_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * Whether a browser is sending this change from a page on another origin.
 *
 * The session cookie is SameSite=Lax, which stops other *sites* but not other
 * origins on the same site (another port on localhost, a sibling subdomain), so
 * the origin is checked as well. A browser always sends Origin on a cross-origin
 * POST/PUT/PATCH/DELETE; its absence means a script or server, which holds no
 * ambient cookie to abuse. "null" (sandboxed frames) is refused.
 */
function isCrossOriginChange(request: Request): boolean {
  if (READ_ONLY_METHODS.has(request.method)) return false;
  const origin = request.headers.get("origin");
  if (!origin) return false;
  try {
    const host = new URL(origin).host;
    return host !== new URL(env.publicUrl).host && host !== request.headers.get("host");
  } catch {
    return true;
  }
}

/**
 * Wraps a handler so thrown auth and validation errors become responses, and
 * anything else becomes a 500 without leaking internals.
 *
 * Also the rate-limit chokepoint: every route already passes through here, and
 * it runs on the Node runtime where Redis is reachable.
 */
export function handler<A extends unknown[]>(
  fn: (...args: A) => Promise<Response>,
  options: HandlerOptions = {},
): (...args: A) => Promise<Response> {
  return async (...args: A) => {
    const started = performance.now();
    const incoming = args[0] instanceof Request ? args[0] : undefined;
    // Every response names its request, so a person's "it said something went wrong" can be found in the log.
    const requestId = incoming?.headers.get("x-request-id")?.match(/^[A-Za-z0-9._-]{8,64}$/)?.[0] ?? crypto.randomUUID();
    const response = await respond(requestId, args);
    try {
      response.headers.set("x-request-id", requestId);
    } catch {
      /* an immutable response (one fetched from elsewhere): the id stays in the log */
    }
    if (incoming) logRequest(incoming, response.status, performance.now() - started, requestId);
    return response;
  };

  async function respond(requestId: string, args: A): Promise<Response> {
    try {
      const incoming = args[0] instanceof Request ? args[0] : undefined;
      // A NUL in a path segment or query value would reach Postgres and fail
      // there as a 500; it is never valid input.
      if (incoming && /%00|\u0000/i.test(incoming.url)) {
        return problem(400, "invalid_request", "The address contains a character that is not allowed");
      }
      if (incoming && !options.allowCrossOrigin && isCrossOriginChange(incoming)) {
        return problem(403, "cross_origin", "Requests from another origin are not allowed");
      }
      // An app is held to what it was granted: a token without a write scope cannot change anything, and a narrow scope reads only its area.
      if (incoming && /^Bearer\s+hlx_oat_/i.test(incoming.headers.get("authorization") ?? "")) {
        const scopes = await oauthScopesOf(incoming.headers.get("authorization"));
        if (scopes) {
          if (!READ_ONLY_METHODS.has(incoming.method)) {
            if (!scopes.some(scopeAllowsWriting)) return problem(403, "insufficient_scope", "This token was only granted read access");
          } else if (!scopesAllowReading(scopes, new URL(incoming.url).pathname)) {
            return problem(403, "insufficient_scope", "This token was not granted access to this");
          }
        }
      }
      const rule = options.rateLimit === undefined ? DEFAULT_RULE : options.rateLimit;
      if (rule) {
        const request = args[0] instanceof Request ? args[0] : undefined;
        const outcome = await consume(request, rule);
        if (!outcome.allowed) {
          return NextResponse.json(
            { code: "rate_limited", message: "Too many requests", status: 429 },
            { status: 429, headers: { "Retry-After": String(outcome.retryAfterSeconds) } },
          );
        }
      }

      const release = options.lane ? await laneFor(options.lane).acquire() : null;
      try {
        return await fn(...args);
      } finally {
        release?.();
      }
    } catch (error) {
      if (error instanceof BusyError) {
        return problem(503, error.code, error.message, { "Retry-After": String(error.retryAfterSeconds) });
      }
      // Redis unreachable on a route that needs it: a clean, retryable 503, not a 500.
      if (isRedisUnavailable(error)) {
        increment("redis.unavailable", "request");
        logThrottled("redis-unavailable-request", 60_000, () => `[redis] unreachable while handling a request: ${String(error)}`);
        return problem(503, "unavailable", "This is temporarily unavailable. Please try again in a minute.", { "Retry-After": "10" });
      }
      // Every database connection busy for too long, or the database restarting: retryable, not a bug.
      if (isDatabaseBusy(error)) {
        increment("database.busy", "request");
        logThrottled("database-busy-request", 30_000, () => `[db] no connection available while handling a request: ${error instanceof Error ? error.message : String(error)}`);
        return problem(503, "busy", "The server is busy. Please try again in a moment.", { "Retry-After": "2" });
      }
      // The database refused to put a limited guest in a channel outside their list (migration 0052): whatever route it was, it is the same answer.
      if (typeof error === "object" && error !== null && (error as { code?: unknown }).code === "HX403") {
        return problem(403, "guest_channel_limit", "This guest is limited to certain channels and cannot be added to this one.");
      }
      // ...or already in as many channels as the number they are allowed (migration 0053).
      if (typeof error === "object" && error !== null && (error as { code?: unknown }).code === "HX404") {
        return problem(403, "guest_channel_cap", "This guest is already in as many channels as they are allowed.");
      }
      if (error instanceof UnauthorizedError) {
        return problem(401, "unauthorized", "Not signed in");
      }
      if (error instanceof ForbiddenError) {
        return problem(403, "forbidden", error.message);
      }
      if (error instanceof LimitError) {
        return problem(error.status, error.code, error.message);
      }
      if (error instanceof NotFoundError) {
        return problem(404, "not_found", error.message);
      }
      if (error instanceof ValidationError) {
        return NextResponse.json(
          { code: "invalid_request", message: error.message, status: 400, issues: error.issues },
          { status: 400 },
        );
      }
      log.error("[api] unhandled error in a request handler", {
        requestId,
        method: args[0] instanceof Request ? args[0].method : undefined,
        path: args[0] instanceof Request ? safePath(args[0].url) : undefined,
        err: error instanceof Error ? { name: error.name, message: error.message, stack: error.stack?.split("\n").slice(0, 8).join("\n") } : String(error),
      });
      return problem(500, "internal_error", "Something went wrong");
    }
  }
}

/** One line for a request that went wrong or was slow (LOG_REQUESTS=all: every request, =off: none). */
function logRequest(request: Request, status: number, ms: number, requestId: string): void {
  const mode = requestLogging();
  if (mode === "off") return;
  const notable = status >= 500 || status === 429 || ms >= 2000;
  if (mode === "errors" && !notable) return;
  const ip = clientIpFromHeaders(request.headers);
  const fields = { requestId, method: request.method, path: safePath(request.url), status, ms: Math.round(ms), ...(ip ? { ip } : {}) };
  if (status >= 500) log.error("[request] failed", fields);
  else if (notable) log.warn(status === 429 ? "[request] rate limited" : "[request] slow", fields);
  else log.info("[request]", fields);
}

/**
 * Turned into a 404 by `handler`. Used where the honest answer is 403 but
 * saying so would confirm that something exists — a message in a channel the
 * caller cannot see, or anything in another workspace.
 */
export class NotFoundError extends Error {
  constructor(message = "Not found") {
    super(message);
    this.name = "NotFoundError";
  }
}

/**
 * Thrown by `parseBody`; turned into a 400 by `handler`.
 *
 * Carries the field-level detail so a client can show it against the right
 * input rather than as a generic failure.
 */
export class ValidationError extends Error {
  status = 400;
  constructor(public readonly issues: { path: string; message: string }[]) {
    super("Request body is invalid");
    this.name = "ValidationError";
  }
}

/** Bodies larger than this are rejected before parsing. */
const MAX_BODY_BYTES = 1024 * 1024;

/** Text containing U+0000 cannot be stored by Postgres; refuse it up front rather than 500 later. */
function containsNul(value: unknown, depth = 0): boolean {
  if (depth > 64) return true; // nothing legitimate nests this deep
  if (typeof value === "string") return value.includes("\0");
  if (Array.isArray(value)) return value.some((item) => containsNul(item, depth + 1));
  if (value && typeof value === "object") {
    return Object.entries(value).some(([key, item]) => key.includes("\0") || containsNul(item, depth + 1));
  }
  return false;
}

/**
 * Parses and validates a JSON body against a schema.
 *
 * Replaces the previous `readJson<T>`, whose generic was a compile-time cast
 * and which returned `{}` on a parse failure — so a malformed body silently
 * became an empty object and every "required field" check was the only real
 * validation in the system.
 */
export async function parseBody<T>(request: Request, schema: ZodType<T>): Promise<T> {
  const bytes = await readBytes(request, MAX_BODY_BYTES);
  if (!bytes) throw new ValidationError([{ path: "", message: "Request body is too large" }]);

  let raw: unknown;
  try {
    raw = JSON.parse(bytes.toString("utf8"));
  } catch {
    throw new ValidationError([{ path: "", message: "Body must be valid JSON" }]);
  }
  if (containsNul(raw)) {
    throw new ValidationError([{ path: "", message: "Text contains a character that is not allowed" }]);
  }

  const result = schema.safeParse(raw);
  if (!result.success) {
    throw new ValidationError(
      result.error.issues.map((issue) => ({
        path: issue.path.join("."),
        message: issue.message,
      })),
    );
  }
  return result.data;
}
