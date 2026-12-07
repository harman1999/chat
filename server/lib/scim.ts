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
  group: "urn:ietf:params:scim:schemas:core:2.0:Group",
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

/* --------------------------------- groups ---------------------------------- */

export const MAX_GROUP_MEMBERS = 1000;
const MAX_GROUP_NAME = 80;

export interface ScimGroupAttributes {
  displayName?: string;
  externalId?: string | null;
  /** The people ("value" is their Helix id), when the request names them. */
  members?: string[];
}

function groupName(value: unknown): string {
  const name = text(value, "displayName", MAX_GROUP_NAME);
  if (!name) throw new ScimError(400, "invalidValue", "displayName cannot be empty");
  return name;
}

function memberIds(value: unknown): string[] {
  if (!Array.isArray(value)) throw new ScimError(400, "invalidValue", "members must be a list");
  if (value.length > MAX_GROUP_MEMBERS) throw new ScimError(400, "tooMany", `A request can name at most ${MAX_GROUP_MEMBERS} members`);
  const ids = value.map((item) => {
    const id = item && typeof item === "object" ? (item as { value?: unknown }).value : undefined;
    if (typeof id !== "string" || !id || id.length > 200) throw new ScimError(400, "invalidValue", "Each member needs a value (the person's id)");
    return id;
  });
  return [...new Set(ids)];
}

/** The attributes in the body of a group create (POST) or replace (PUT). */
export function extractGroup(body: unknown): ScimGroupAttributes {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new ScimError(400, "invalidSyntax", "The request body must be a JSON object");
  const out: ScimGroupAttributes = {};
  for (const [key, value] of Object.entries(body as Record<string, unknown>)) {
    switch (key.toLowerCase()) {
      case "displayname": out.displayName = groupName(value); break;
      case "externalid": out.externalId = value === null || value === "" ? null : text(value, "externalId", 255); break;
      case "members": out.members = memberIds(value ?? []); break;
      default: break;
    }
  }
  return out;
}

export type GroupOperation =
  | { kind: "rename"; name: string }
  | { kind: "externalId"; value: string | null }
  | { kind: "add"; ids: string[] }
  | { kind: "remove"; ids: string[] | "all" }
  | { kind: "replace"; ids: string[] };

/**
 * The operations in a group PatchOp, in order. Understands what Okta and Entra send: members added
 * (`path: "members"`), removed by filter (`members[value eq "id"]`) or by a value list, replaced
 * wholesale, and the name changed by path or by a path-less object.
 */
export function applyGroupPatch(body: unknown): GroupOperation[] {
  const operations = (body as { Operations?: unknown })?.Operations ?? (body as { operations?: unknown })?.operations;
  if (!Array.isArray(operations) || operations.length === 0) throw new ScimError(400, "invalidSyntax", "A PatchOp request needs an Operations list");
  if (operations.length > 50) throw new ScimError(400, "tooMany", "Too many operations in one request");

  const out: GroupOperation[] = [];
  for (const raw of operations as PatchOperation[]) {
    const op = typeof raw?.op === "string" ? raw.op.toLowerCase() : "";
    if (!["add", "replace", "remove"].includes(op)) throw new ScimError(400, "invalidValue", `Unknown operation "${String(raw?.op)}"`);
    const path = typeof raw.path === "string" ? raw.path.trim() : "";
    const filtered = /^members\[\s*value\s+eq\s+"((?:[^"\\]|\\.)*)"\s*\]$/i.exec(path);

    if (filtered) {
      if (op !== "remove") throw new ScimError(400, "invalidPath", "A filtered members path can only be used to remove");
      out.push({ kind: "remove", ids: [filtered[1].replace(/\\(["\\])/g, "$1")] });
    } else if (path.toLowerCase() === "members") {
      if (op === "remove") out.push({ kind: "remove", ids: raw.value === undefined ? "all" : memberIds(raw.value) });
      else if (op === "add") out.push({ kind: "add", ids: memberIds(raw.value) });
      else out.push({ kind: "replace", ids: memberIds(raw.value ?? []) });
    } else if (path.toLowerCase() === "displayname") {
      if (op === "remove") throw new ScimError(400, "mutability", "displayName cannot be removed");
      out.push({ kind: "rename", name: groupName(raw.value) });
    } else if (path.toLowerCase() === "externalid") {
      out.push({ kind: "externalId", value: op === "remove" || raw.value === null || raw.value === "" ? null : text(raw.value, "externalId", 255) });
    } else if (!path) {
      if (op === "remove") throw new ScimError(400, "noTarget", "A remove operation needs a path");
      if (!raw.value || typeof raw.value !== "object" || Array.isArray(raw.value)) throw new ScimError(400, "invalidSyntax", "A path-less operation needs an object value");
      for (const [key, value] of Object.entries(raw.value as Record<string, unknown>)) {
        if (key.toLowerCase() === "displayname") out.push({ kind: "rename", name: groupName(value) });
        else if (key.toLowerCase() === "externalid") out.push({ kind: "externalId", value: value === null || value === "" ? null : text(value, "externalId", 255) });
        else if (key.toLowerCase() === "members") out.push({ kind: op === "add" ? "add" : "replace", ids: memberIds(value) });
      }
    }
    // any other path is an attribute a group does not have here: ignored
  }
  return out;
}

/* ----------------------------- attribute mapping ---------------------------- */

/**
 * Which attribute of a SCIM user fills each field here. The defaults are what the standard says;
 * a workspace changes them when its provider sends the same thing somewhere else, or when a field
 * should stay under people's own control ("ignore": the provider's value is never used).
 */
export interface ScimMapping {
  /** What the display name is taken from. */
  displayName: "displayName" | "formatted" | "givenName" | "ignore";
  /** What the full name is built from. */
  fullName: "name" | "displayName" | "ignore";
  title: "title" | "ignore";
  department: "department" | "ignore";
  /** The sign-in address: the userName, or the primary entry of `emails`. */
  email: "userName" | "emails";
}

export const DEFAULT_MAPPING: ScimMapping = { displayName: "displayName", fullName: "name", title: "title", department: "department", email: "userName" };

export const MAPPING_CHOICES: { [K in keyof ScimMapping]: ScimMapping[K][] } = {
  displayName: ["displayName", "formatted", "givenName", "ignore"],
  fullName: ["name", "displayName", "ignore"],
  title: ["title", "ignore"],
  department: ["department", "ignore"],
  email: ["userName", "emails"],
};

/** A stored mapping read back: anything missing or no longer valid falls back to the default. */
export function readMapping(stored: unknown): ScimMapping {
  const source = stored && typeof stored === "object" ? (stored as Record<string, unknown>) : {};
  const out = { ...DEFAULT_MAPPING } as Record<string, string>;
  for (const key of Object.keys(MAPPING_CHOICES) as (keyof ScimMapping)[]) {
    if ((MAPPING_CHOICES[key] as string[]).includes(source[key] as string)) out[key] = source[key] as string;
  }
  return out as unknown as ScimMapping;
}

/**
 * What the provider sent, re-pointed by the mapping. `userName` and `email` can both be absent from
 * a patch, so nothing here invents a value: an attribute is only moved, or dropped.
 */
export function applyMapping(input: ScimAttributes, mapping: ScimMapping): ScimAttributes {
  const out: ScimAttributes = { ...input };

  switch (mapping.displayName) {
    case "formatted": out.displayName = input.formatted; break;
    case "givenName": out.displayName = input.givenName; break;
    case "ignore": out.displayName = undefined; break;
    default: break;
  }
  if (out.displayName === "") out.displayName = undefined;

  if (mapping.fullName === "displayName") {
    out.formatted = input.displayName;
    out.givenName = undefined;
    out.familyName = undefined;
  } else if (mapping.fullName === "ignore") {
    out.formatted = undefined;
    out.givenName = undefined;
    out.familyName = undefined;
  }

  if (mapping.title === "ignore") out.title = undefined;
  if (mapping.department === "ignore") out.department = undefined;

  // The address: with "emails" it ends up in userName, which is what the rest reads, and the
  // userName the provider sent is not used for it. (With "userName" a request that only has emails
  // still works, as before.)
  if (mapping.email === "emails") {
    out.userName = input.email;
    out.email = undefined;
  }

  for (const key of Object.keys(out) as (keyof ScimAttributes)[]) if (out[key] === undefined) delete out[key];
  return out;
}

/** What a person would look like if this were created: for the "try it" box beside the mapping. */
export function previewFields(attributes: ScimAttributes): { email: string | null; fullName: string; displayName: string; title: string; department: string } {
  const email = attributes.userName ?? attributes.email ?? null;
  const fullName = attributes.formatted || [attributes.givenName, attributes.familyName].filter(Boolean).join(" ") || attributes.displayName || (email ? email.split("@")[0] : "");
  return { email, fullName, displayName: attributes.displayName ?? fullName, title: attributes.title ?? "", department: attributes.department ?? "" };
}
