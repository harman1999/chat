/**
 * Transport shim.
 *
 * Today every service resolves against the in-memory mock dataset. When the
 * backend lands, only this file changes: `request()` gains a real `fetch` call
 * against `NEXT_PUBLIC_API_URL` and the mock branch is deleted. Services and
 * components keep their current signatures.
 */
import type { ApiError } from "@/types";

export const API_BASE_URL = process.env.NEXT_PUBLIC_API_URL ?? "/api/v1";

export const USE_MOCK_TRANSPORT = process.env.NEXT_PUBLIC_USE_MOCK !== "false";

/** Simulated latency so loading states are exercised during development. */
const MOCK_LATENCY_MS = 220;

export function isApiError(value: unknown): value is ApiError {
  return typeof value === "object" && value !== null && "code" in value && "status" in value;
}

export async function mockResolve<T>(value: T, latency = MOCK_LATENCY_MS): Promise<T> {
  await new Promise((resolve) => setTimeout(resolve, latency));
  return value;
}

export interface RequestOptions extends Omit<RequestInit, "body"> {
  body?: unknown;
  signal?: AbortSignal;
}

/** How many times a read is asked again after a "busy" answer. */
export const BUSY_RETRIES = 4;
/** How long to wait before asking again: what the server asked for (2 s when it did not say), a little longer each time, plus up to 3 s of chance. */
export function busyWaitMs(retryAfterSeconds: number, attempt: number, chance: number): number {
  const told = Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0 ? Math.min(retryAfterSeconds, 30) : 2;
  return Math.round(told * 1000 * attempt + chance * 3000);
}

export async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const { body, headers, ...rest } = options;
  // A file goes up as its own bytes, typed as itself; anything else is JSON.
  const isFile = typeof Blob !== "undefined" && body instanceof Blob;
  const init: RequestInit = {
    ...rest,
    headers: {
      "Content-Type": isFile ? body.type || "application/octet-stream" : "application/json",
      ...headers,
    },
    body: body === undefined ? undefined : isFile ? body : JSON.stringify(body),
    credentials: "include",
  };
  // "Busy" (503): the server is saying "not this second" and when to come back. A page that is only reading asks again after that, with a
  // random extra wait so a crowd that was turned away together does not come back together. Only for reads: a write is never repeated for the person.
  const isRead = (rest.method ?? "GET").toUpperCase() === "GET";
  let response = await fetch(`${API_BASE_URL}${path}`, init);
  for (let attempt = 1; isRead && response.status === 503 && attempt <= BUSY_RETRIES && !rest.signal?.aborted; attempt++) {
    const told = Number(response.headers.get("retry-after"));
    await response.body?.cancel().catch(() => undefined);
    await new Promise((resolve) => setTimeout(resolve, busyWaitMs(told, attempt, Math.random())));
    response = await fetch(`${API_BASE_URL}${path}`, init);
  }

  if (!response.ok) {
    // The API answers failures as { code, message, status }. Preferring that
    // body over the bare status is what lets a form say which field to fix
    // rather than "Request failed"; the status is still the fallback, since an
    // upstream proxy can fail the request before a handler ever runs.
    const body = (await response.json().catch(() => null)) as Partial<ApiError> | null;
    const error: ApiError = {
      code: body?.code ?? `http_${response.status}`,
      // The proxy's own rate limit answers 429 with no body (and HTTP/2 has no status text).
      message: body?.message || (response.status === 429 ? "Too many attempts. Wait a minute and try again." : response.statusText) || "Request failed",
      status: response.status,
      details: body ?? undefined,
    };
    throw error;
  }

  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}
