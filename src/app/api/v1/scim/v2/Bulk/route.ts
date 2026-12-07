import { bulkTarget, fillBulkIds, parseBulk, SCHEMA, ScimError } from "@server/lib/scim";
import { readScimBody, scimJson, scimRoute } from "@server/lib/scim-http";
import { DELETE as groupDelete, PATCH as groupPatch, PUT as groupPut } from "../Groups/[id]/route";
import { POST as groupCreate } from "../Groups/route";
import { DELETE as userDelete, PATCH as userPatch, PUT as userPut } from "../Users/[id]/route";
import { POST as userCreate } from "../Users/route";

type Handler = (request: Request, ctx: { params: Promise<{ id: string }> }) => Promise<Response>;

const HANDLERS: Record<"Users" | "Groups", { POST: Handler; PUT: Handler; PATCH: Handler; DELETE: Handler }> = {
  Users: { POST: userCreate as Handler, PUT: userPut as Handler, PATCH: userPatch as Handler, DELETE: userDelete as Handler },
  Groups: { POST: groupCreate as Handler, PUT: groupPut as Handler, PATCH: groupPatch as Handler, DELETE: groupDelete as Handler },
};

/**
 * Many changes in one request (RFC 7644 §3.7): create, replace, change and delete people and groups.
 *
 * Each operation is run by the very same code as its single-request equivalent, with the same token, so
 * it has the same validation, the same refusals (administrators are never changed, groups never give
 * roles) and the same audit entries. In order: a POST's `bulkId` can be used by later operations as
 * `bulkId:<name>` in `data` or a path (a group's member that was created a line earlier). With
 * `failOnErrors: N` it stops after N failures and leaves the rest undone.
 */
export const POST = scimRoute(async (scim, request) => {
  const bulk = parseBulk(await readScimBody(request));
  const authorization = request.headers.get("authorization") ?? "";
  const created = new Map<string, string>();
  const results: Record<string, unknown>[] = [];
  let failures = 0;

  for (const op of bulk.operations) {
    const entry: Record<string, unknown> = { method: op.method, ...(op.bulkId ? { bulkId: op.bulkId } : {}) };
    const respond = (status: number, detail?: ScimError | { scimType?: string; detail: string }) => {
      results.push({ ...entry, status: String(status), ...(detail ? { response: { schemas: [SCHEMA.error], status: String(status), ...("scimType" in detail && detail.scimType ? { scimType: detail.scimType } : {}), detail: detail instanceof Error ? detail.message : detail.detail } } : {}) });
      if (status >= 400) failures += 1;
    };

    const path = fillBulkIds(op.path, created);
    const data = op.data === undefined ? undefined : fillBulkIds(op.data, created);
    if (path === null || data === null) {
      respond(409, { scimType: "noTarget", detail: "This refers to a bulkId that has not been created (it must come earlier in the request)." });
    } else {
      const target = bulkTarget(op.method, path);
      if (!target) {
        respond(400, { scimType: "invalidPath", detail: "Bulk operations work on /Users and /Groups (POST to the collection; PUT, PATCH and DELETE on one by id)." });
      } else {
        const init: RequestInit = { method: op.method, headers: { authorization, "content-type": "application/scim+json" }, ...(data === undefined ? {} : { body: JSON.stringify(data) }) };
        const sub = new Request(`${scim.baseUrl}${path}`, init);
        const reply = await HANDLERS[target.collection][op.method](sub, { params: Promise.resolve({ id: target.id ?? "" }) });
        const text = reply.status === 204 ? "" : await reply.text();
        const json = text ? (JSON.parse(text) as { id?: string; detail?: string; scimType?: string }) : {};
        entry.location = reply.headers.get("Location") ?? `${scim.baseUrl}${path}`;
        if (op.method === "POST" && reply.status === 201 && op.bulkId && json.id) created.set(op.bulkId, json.id);
        if (reply.status >= 400) respond(reply.status, { scimType: json.scimType, detail: json.detail ?? "The operation failed." });
        else respond(reply.status);
      }
    }
    if (bulk.failOnErrors !== null && failures >= bulk.failOnErrors) break;
  }

  return scimJson({ schemas: [SCHEMA.bulkResponse], Operations: results });
});
