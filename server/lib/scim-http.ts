import { NextResponse } from "next/server";
import { LimitError } from "./limits";
import { env } from "../env";
import { scimRepo } from "../repo/scim";
import { BusyError } from "./busy";
import { readBytes } from "./body";
import { consume, SCIM_AUTH_FAILURE_RULE, SCIM_RULE } from "./rate-limit";
import { SCHEMA, ScimError, type ScimMapping } from "./scim";
import { hashSecret } from "./secrets";

/**
 * The HTTP shell around the SCIM endpoints.
 *
 * They are not a second way into the application: nothing here looks at a session cookie
 * (so a browser can never be tricked into calling them), and the only credential is the
 * provider's bearer token. Answers use the SCIM media type and the SCIM error format,
 * because providers parse them.
 */
export const SCIM_CONTENT_TYPE = "application/scim+json; charset=utf-8";
export const scimBaseUrl = () => `${env.publicUrl}/api/v1/scim/v2`;

export function scimJson(data: unknown, init: ResponseInit = {}): NextResponse {
  const headers = new Headers(init.headers);
  headers.set("Content-Type", SCIM_CONTENT_TYPE);
  headers.set("Cache-Control", "no-store");
  return new NextResponse(JSON.stringify(data), { ...init, headers });
}

export function scimErrorResponse(status: number, detail: string, scimType?: string, headers: HeadersInit = {}): NextResponse {
  return scimJson({ schemas: [SCHEMA.error], status: String(status), ...(scimType ? { scimType } : {}), detail }, { status, headers });
}

export interface ScimContext {
  workspaceId: string;
  /** Who actions are recorded against (whoever made the token). */
  actorId: string | null;
  baseUrl: string;
  /** How this workspace maps provider attributes (Administration → Authentication). */
  mapping: ScimMapping;
}

async function authenticate(request: Request): Promise<ScimContext> {
  const header = request.headers.get("authorization") ?? "";
  const presented = /^Bearer\s+(\S+)\s*$/i.exec(header)?.[1] ?? "";
  const token = presented.startsWith("hlx_scim_") && presented.length < 100 ? await scimRepo.tokenByHash(hashSecret(presented)) : null;

  if (!token) {
    // Someone guessing tokens is slowed to a crawl, per address.
    const attempts = await consume(request, SCIM_AUTH_FAILURE_RULE);
    if (!attempts.allowed) throw new ScimError(429, undefined, "Too many failed attempts. Try again shortly.");
    throw new ScimError(401, undefined, "A valid bearer token is required");
  }

  const allowance = await consume(request, SCIM_RULE, `scim:${token.workspaceId}`);
  if (!allowance.allowed) throw new ScimError(429, undefined, "Too many requests. Slow down and retry.");
  void scimRepo.touchToken(token.id);
  const [actorId, mapping] = await Promise.all([scimRepo.actor(token.workspaceId, token.createdBy), scimRepo.mapping(token.workspaceId)]);
  return { workspaceId: token.workspaceId, actorId, baseUrl: scimBaseUrl(), mapping };
}

/** Wraps a SCIM endpoint: authenticates, and turns every failure into a SCIM error. */
export function scimRoute<A extends unknown[]>(fn: (scim: ScimContext, request: Request, ...rest: A) => Promise<Response>) {
  return async (request: Request, ...rest: A): Promise<Response> => {
    try {
      return await fn(await authenticate(request), request, ...rest);
    } catch (error) {
      if (error instanceof ScimError) {
        const headers: Record<string, string> = error.status === 401 ? { "WWW-Authenticate": 'Bearer realm="scim"' } : {};
        return scimErrorResponse(error.status, error.message, error.scimType, headers);
      }
      if (error instanceof LimitError) return scimErrorResponse(error.status, error.message);
      if (error instanceof BusyError) return scimErrorResponse(503, "The server is busy. Retry shortly.", undefined, { "Retry-After": "2" });
      console.error("[scim]", error);
      return scimErrorResponse(500, "Something went wrong");
    }
  };
}

/** The JSON body of a request, within one megabyte. */
export async function readScimBody(request: Request): Promise<unknown> {
  const bytes = await readBytes(request, 1024 * 1024);
  if (!bytes) throw new ScimError(413, "invalidValue", "The request body is too large");
  try {
    return JSON.parse(bytes.toString("utf8"));
  } catch {
    throw new ScimError(400, "invalidSyntax", "The request body is not valid JSON");
  }
}
