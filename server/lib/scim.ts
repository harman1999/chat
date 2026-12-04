/**
 * SCIM 2.0 (RFC 7643 / 7644), the pure parts: what a request means, with no database.
 *
 * Identity providers disagree on details, and the disagreements are where integrations
 * break, so this is deliberately forgiving about *form* and strict about *content*:
 * operation names and attribute names may be any case, booleans may be real or the
 * strings "True"/"False" (Microsoft Entra ID sends those), a patch may name a path or
 * hand over an object, and attributes this server does not model are ignored rather than
 * refused. But every value that does reach the database is checked.
 */

export const SCHEMA = {
  user: "urn:ietf:params:scim:schemas:core:2.0:User",
  enterprise: "urn:ietf:params:scim:schemas:extension:enterprise:2.0:User",
  list: "urn:ietf:params:scim:api:messages:2.0:ListResponse",
  error: "urn:ietf:params:scim:api:messages:2.0:Error",
  patch: "urn:ietf:params:scim:api:messages:2.0:PatchOp",
  config: "urn:ietf:params:scim:schemas:core:2.0:ServiceProviderConfig",
  resourceType: "urn:ietf:params:scim:schemas:core:2.0:ResourceType",
  schema: "urn:ietf:params:scim:schemas:core:2.0:Schema",
} as const;

export type ScimErrorType = "invalidFilter" | "invalidSyntax" | "invalidPath" | "invalidValue" | "uniqueness" | "mutability" | "noTarget" | "tooMany";

/** Thrown anywhere in a SCIM request; becomes a SCIM error response. */
export class ScimError extends Error {
  constructor(
    public status: number,
    public scimType: ScimErrorType | undefined,
    detail: string,
  ) {
    super(detail);
    this.name = "ScimError";
  }
}

/** The attributes this server models, flattened. Everything else in a SCIM user is ignored. */
export interface ScimAttributes {
  userName?: string;
  externalId?: string | null;
  givenName?: string;
  familyName?: string;
  formatted?: string;
  displayName?: string;
  title?: string;
  department?: string;
  /** The primary (or first) email. */
  email?: string;
  active?: boolean;
}

const MAX_TEXT = 120;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** True, false, "True", "false"… and nothing else. */
export function toBoolean(value: unknown): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    const text = value.trim().toLowerCase();
    if (text === "true") return true;
    if (text === "false") return false;
  }
  throw new ScimError(400, "invalidValue", `"${String(value)}" is not true or false`);
}

function text(value: unknown, what: string, max = MAX_TEXT): string {
  if (typeof value !== "string") throw new ScimError(400, "invalidValue", `${what} must be a string`);
  const trimmed = value.trim();
  // Control characters (and NUL, which Postgres cannot store) never belong in a name.
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) throw new ScimError(400, "invalidValue", `${what} contains characters that are not allowed`);
  if (trimmed.length > max) throw new ScimError(400, "invalidValue", `${what} is too long`);
  return trimmed;
}

export function normaliseUserName(value: unknown): string {
  const userName = text(value, "userName", 254).toLowerCase();
  if (!EMAIL.test(userName)) throw new ScimError(400, "invalidValue", "userName must be an email address");
  return userName;
}

/** "Ada Lovelace" -> given "Ada", family "Lovelace". */
export function splitName(full: string): { givenName: string; familyName: string } {
  const parts = full.trim().split(/\s+/).filter(Boolean);
  return { givenName: parts.slice(0, -1).join(" ") || parts[0] || "", familyName: parts.length > 1 ? parts[parts.length - 1] : "" };
}

/** The attributes named by one flat key, as a provider may send them in a value object. */
function setAttribute(into: ScimAttributes, key: string, value: unknown): void {
  switch (key.toLowerCase()) {
    case "username": into.userName = normaliseUserName(value); break;
    case "externalid": into.externalId = value === null || value === "" ? null : text(value, "externalId", 255); break;
    case "displayname": into.displayName = text(value, "displayName"); break;
    case "title": into.title = value === null ? "" : text(value, "title"); break;
    case "active": into.active = toBoolean(value); break;
    case "name":
      if (value && typeof value === "object") {
        for (const [part, inner] of Object.entries(value as Record<string, unknown>)) setAttribute(into, `name.${part}`, inner);
      }
      break;
    case "name.givenname": into.givenName = text(value ?? "", "name.givenName"); break;
    case "name.familyname": into.familyName = text(value ?? "", "name.familyName"); break;
    case "name.formatted": into.formatted = text(value ?? "", "name.formatted"); break;
    case "emails":
      if (Array.isArray(value)) {
        const list = value.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object");
        const chosen = list.find((item) => item.primary === true || item.primary === "True" || item.primary === "true") ?? list.find((item) => String(item.type ?? "").toLowerCase() === "work") ?? list[0];
        if (chosen?.value !== undefined) into.email = normaliseUserName(chosen.value);
      }
      break;
    case "department":
    case SCHEMA.enterprise.toLowerCase() + ":department":
      into.department = value === null ? "" : text(value, "department");
      break;
    case SCHEMA.enterprise.toLowerCase():
      if (value && typeof value === "object") for (const [inner, v] of Object.entries(value as Record<string, unknown>)) setAttribute(into, inner, v);
      break;
    default:
      break; // an attribute this server does not model: ignored, as the standard allows
  }
}

/** The attributes in the body of a create (POST) or replace (PUT). */
export function extractAttributes(body: unknown): ScimAttributes {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new ScimError(400, "invalidSyntax", "The request body must be a JSON object");
  const attributes: ScimAttributes = {};
  for (const [key, value] of Object.entries(body as Record<string, unknown>)) {
    if (key === "schemas" || key === "id" || key === "meta") continue;
    setAttribute(attributes, key, value);
  }
  return attributes;
}

export interface PatchOperation {
  op?: unknown;
  path?: unknown;
  value?: unknown;
}

/**
 * Applies a PatchOp request to attributes. Returns the changed ones.
 *
 * Understands the forms real providers send: `{op:"replace", path:"active", value:false}`,
 * Entra's `{op:"Replace", path:"active", value:"False"}`, Okta's path-less
 * `{op:"replace", value:{active:false}}`, a path into a filter
 * (`emails[type eq "work"].value`), and the enterprise extension's department.
 */
export function applyPatch(body: unknown): ScimAttributes {
  const operations = (body as { Operations?: unknown })?.Operations ?? (body as { operations?: unknown })?.operations;
  if (!Array.isArray(operations) || operations.length === 0) throw new ScimError(400, "invalidSyntax", "A PatchOp request needs an Operations list");
  if (operations.length > 50) throw new ScimError(400, "tooMany", "Too many operations in one request");

  const changed: ScimAttributes = {};
  for (const raw of operations as PatchOperation[]) {
    const op = typeof raw?.op === "string" ? raw.op.toLowerCase() : "";
    if (!["add", "replace", "remove"].includes(op)) throw new ScimError(400, "invalidValue", `Unknown operation "${String(raw?.op)}"`);

    let path = typeof raw.path === "string" ? raw.path.trim() : "";
    // emails[type eq "work"].value, emails[primary eq true].value -> the email address
    if (/^emails\b/i.test(path)) path = "emails.value";
    if (/^name\./i.test(path)) path = path.toLowerCase().replace(/^name\.(\w)/, (_m, c) => `name.${c}`);

    if (op === "remove") {
      // Removing something optional blanks it; removing what the person cannot do without is refused.
      const key = path.toLowerCase();
      if (["title", "department", SCHEMA.enterprise.toLowerCase() + ":department"].includes(key)) setAttribute(changed, key, "");
      else if (key === "externalid") changed.externalId = null;
      else if (["username", "active", "emails.value", "emails", "displayname"].includes(key)) throw new ScimError(400, "mutability", `${path} cannot be removed`);
      continue; // other attributes are not modelled
    }

    if (!path) {
      // Path-less: the value is an object of attributes.
      if (!raw.value || typeof raw.value !== "object" || Array.isArray(raw.value)) throw new ScimError(400, "invalidSyntax", "A path-less operation needs an object value");
      for (const [key, value] of Object.entries(raw.value as Record<string, unknown>)) setAttribute(changed, key, value);
    } else if (path.toLowerCase() === "emails.value") {
      setAttribute(changed, "emails", [{ value: raw.value, primary: true }]);
    } else {
      setAttribute(changed, path, raw.value);
    }
  }
  return changed;
}

/** What a filter asks for. Only equality, the one operator providers use to find a person. */
export interface ScimFilter {
  attribute: "userName" | "externalId" | "id" | "email" | "displayName";
  value: string;
}

const FILTER_ATTRIBUTES: Record<string, ScimFilter["attribute"]> = {
  username: "userName",
  externalid: "externalId",
  id: "id",
  "emails.value": "email",
  "emails": "email",
  displayname: "displayName",
};

/** `userName eq "ada@example.com"`. Anything else is refused clearly rather than guessed at. */
export function parseFilter(filter: string | null): ScimFilter | null {
  if (!filter || !filter.trim()) return null;
  if (filter.length > 300) throw new ScimError(400, "invalidFilter", "The filter is too long");
  const match = /^\s*([A-Za-z][A-Za-z0-9.:_-]*)\s+eq\s+"((?:[^"\\]|\\.)*)"\s*$/i.exec(filter);
  if (!match) throw new ScimError(400, "invalidFilter", 'Only filters of the form attribute eq "value" are supported');
  const attribute = FILTER_ATTRIBUTES[match[1].toLowerCase()];
  if (!attribute) throw new ScimError(400, "invalidFilter", `Filtering by ${match[1]} is not supported`);
  // The value is only ever passed to the database as a parameter; unescape the two escapes SCIM defines.
  return { attribute, value: match[2].replace(/\\(["\\])/g, "$1") };
}

/** Paging: SCIM counts from 1, and a provider may ask for far too much at once. */
export function parsePaging(startIndex: string | null, count: string | null): { startIndex: number; count: number } {
  const start = Number(startIndex ?? 1);
  const size = Number(count ?? 100);
  return {
    startIndex: Number.isInteger(start) && start >= 1 ? Math.min(start, 1_000_000) : 1,
    count: Number.isInteger(size) && size >= 0 ? Math.min(size, 100) : 100,
  };
}
