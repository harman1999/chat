import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { Client, InvalidCredentialsError } from "ldapts";
import { env } from "../env";

/**
 * LDAP / Active Directory: talking to the directory, safely.
 *
 * The things that go wrong with LDAP sign-in are well known, and each has a guard here:
 *  - filter injection: the typed name is escaped (RFC 4515) before it goes into a filter;
 *  - the "empty password" bind, which many servers treat as an anonymous login that
 *    *succeeds*: an empty (or NUL-containing) password never leaves this module;
 *  - clear-text passwords: a plain ldap:// connection is refused unless it upgrades with
 *    STARTTLS, and certificates are always verified (against the system store or the CA the
 *    administrator pasted);
 *  - a directory address as a way to reach internal services: the host is resolved here,
 *    checked, and the connection pinned to the address that was checked;
 *  - two people matching one name: refused, never "the first".
 */

export interface LdapConfig {
  url: string;
  startTls: boolean;
  caPem: string | null;
  bindDn: string;
  bindPassword: string;
  userBase: string;
  userFilter: string;
  emailAttribute: string;
  nameAttribute: string;
  titleAttribute: string | null;
  departmentAttribute: string | null;
  /** Where to look for the groups a person is in (null: groups are not read). */
  groupBase: string | null;
  /** Also count the groups those groups are in, and so on. */
  nestedGroups?: boolean;
}

export type LdapFailure = "config" | "unreachable" | "service_account" | "not_found" | "ambiguous" | "bad_credentials" | "no_email" | "blocked" | "insecure";

export class LdapError extends Error {
  constructor(
    public kind: LdapFailure,
    message: string,
  ) {
    super(message);
    this.name = "LdapError";
  }
}

export interface DirectoryEntry {
  dn: string;
  email: string;
  name: string | null;
  title: string | null;
  department: string | null;
  /**
   * The DNs of the groups this person is a direct member of, when groups are read; null when they are
   * not, or could not be (which must never be taken as "in no groups").
   */
  groups: string[] | null;
}

/* ------------------------------ pure checks ------------------------------ */

/** RFC 4515: the five characters that can change a filter's meaning, written as \hex. */
export function escapeFilterValue(value: string): string {
  return value.replace(/[\\*()\u0000]/g, (char) => `\\${char.charCodeAt(0).toString(16).padStart(2, "0")}`);
}

export const USERNAME_PLACEHOLDER = "{{username}}";

/** The administrator's filter template with the typed name (escaped) put in. */
export function buildFilter(template: string, username: string): string {
  return template.split(USERNAME_PLACEHOLDER).join(escapeFilterValue(username));
}

/** What someone may type as a login name: not empty, not huge, no control characters. */
export function validateUsername(username: string): string {
  const trimmed = username.trim();
  if (!trimmed || trimmed.length > 254 || /[\u0000-\u001f\u007f]/.test(trimmed)) throw new LdapError("config", "That is not a valid sign-in name.");
  return trimmed;
}

/** A password that may be sent to a directory. Empty means an anonymous bind on many servers. */
export function validatePassword(password: string): string {
  if (!password || password.length > 512 || password.includes("\u0000")) throw new LdapError("bad_credentials", "The password was not accepted.");
  return password;
}

export function validateFilterTemplate(template: string): string | null {
  if (!template.includes(USERNAME_PLACEHOLDER)) return `The filter must contain ${USERNAME_PLACEHOLDER}, where the name someone types goes.`;
  if (template.length > 500 || /[\u0000-\u001f]/.test(template)) return "The filter is too long or contains control characters.";
  if (!template.startsWith("(") || !template.endsWith(")")) return "The filter must be wrapped in parentheses, like (mail={{username}}).";
  let depth = 0;
  for (let i = 0; i < template.length; i++) {
    const char = template[i];
    if (char === "\\") i++; // an escaped character
    else if (char === "(") depth++;
    else if (char === ")" && --depth < 0) return "The filter has a closing parenthesis with no opening one.";
  }
  return depth === 0 ? null : "The filter has an opening parenthesis with no closing one.";
}

export function validateDn(label: string, dn: string): string | null {
  if (!dn.includes("=") || dn.length > 500 || /[\u0000-\u001f]/.test(dn)) return `${label} must be a distinguished name like dc=example,dc=com.`;
  return null;
}

export const ATTRIBUTE_NAME = /^[A-Za-z][A-Za-z0-9-]{0,63}$/;

export function parseLdapUrl(url: string): { secure: boolean; host: string; port: number } {
  const match = /^(ldaps?):\/\/([^/:?#\s@]+|\[[0-9a-fA-F:.]+\])(?::(\d{1,5}))?\/?$/.exec(url.trim());
  if (!match) throw new LdapError("config", "The address must look like ldaps://directory.example.com or ldap://directory.example.com:389.");
  const secure = match[1] === "ldaps";
  const port = match[3] ? Number(match[3]) : secure ? 636 : 389;
  if (port < 1 || port > 65535) throw new LdapError("config", "The port is not valid.");
  return { secure, host: match[2].replace(/^\[|\]$/g, ""), port };
}

export interface DirectoryServer {
  secure: boolean;
  host: string;
  port: number;
}

/** Up to this many servers may be listed (the first that answers is used). */
export const MAX_DIRECTORY_SERVERS = 5;

/**
 * The address field may hold several servers of the same directory, separated by spaces, commas or
 * semicolons: "ldaps://dc1.example.com ldaps://dc2.example.com". They are tried in the order given;
 * the next is used only when one cannot be reached.
 */
export function parseLdapUrls(urls: string): DirectoryServer[] {
  const parts = urls.split(/[\s,;]+/).filter(Boolean);
  if (parts.length === 0) throw new LdapError("config", "Give the directory's address.");
  if (parts.length > MAX_DIRECTORY_SERVERS) throw new LdapError("config", `List at most ${MAX_DIRECTORY_SERVERS} servers.`);
  return parts.map(parseLdapUrl);
}

/**
 * Whether the connection will be encrypted: ldaps://, or ldap:// that upgrades with
 * STARTTLS. Anything else sends the directory password in clear text.
 */
export function assertEncrypted(config: Pick<LdapConfig, "url" | "startTls">, allowInsecure = env.ldapAllowInsecure): void {
  // Every listed server, not just the first: one in clear text would be reached on the day the first is down.
  const insecure = parseLdapUrls(config.url).some((server) => !server.secure);
  if (insecure && !config.startTls && !allowInsecure) {
    throw new LdapError("insecure", "This connection is not encrypted, so passwords would cross the network in clear text. Use ldaps://, or turn on STARTTLS.");
  }
}

/**
 * Addresses a directory may never be at. A directory is normally on the private network,
 * so private ranges are fine; but cloud metadata and link-local addresses, "this host", and
 * multicast are never a directory. Loopback only when the install allows private targets.
 */
export function ldapAddressBlocked(address: string, allowLoopback: boolean): boolean {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address)?.[1];
  const ip = mapped ?? address;
  const family = isIP(ip);
  if (family === 4) {
    const [a, b] = ip.split(".").map(Number);
    if (a === 0 || a >= 224) return true; // unspecified, multicast, broadcast, reserved
    if (a === 169 && b === 254) return true; // link-local, including the cloud metadata address
    if (a === 127) return !allowLoopback;
    return false;
  }
  if (family === 6) {
    const value = ip.toLowerCase();
    if (value === "::" || value.startsWith("ff") || value.startsWith("fe8") || value.startsWith("fe9") || value.startsWith("fea") || value.startsWith("feb")) return true;
    if (value === "::1") return !allowLoopback;
    return false;
  }
  return true; // not an address at all
}

/** Finds the address to connect to, refusing unsafe ones. Everything the name resolves to must be allowed. */
export async function resolveDirectoryHost(host: string, allowLoopback = env.allowPrivateOutbound): Promise<string> {
  let addresses: string[];
  if (isIP(host)) addresses = [host];
  else {
    try {
      addresses = (await lookup(host, { all: true })).map((entry) => entry.address);
    } catch {
      throw new LdapError("unreachable", `Could not find "${host}". Check the address.`);
    }
  }
  if (addresses.length === 0) throw new LdapError("unreachable", `Could not find "${host}".`);
  if (addresses.some((address) => ldapAddressBlocked(address, allowLoopback))) {
    throw new LdapError("blocked", "That address is not allowed for a directory (it is local to this server, or a link-local or metadata address).");
  }
  return addresses[0];
}

/* ----------------------------- the connection ----------------------------- */

function explain(error: unknown, where: string): LdapError {
  if (error instanceof LdapError) return error;
  const code = (error as { code?: string })?.code ?? "";
  const message = String((error as Error)?.message ?? error);
  if (error instanceof InvalidCredentialsError) return new LdapError("bad_credentials", "The directory refused those credentials.");
  if (/CERT|SELF_SIGNED|UNABLE_TO_VERIFY|ALTNAME|HOSTNAME_MISMATCH/i.test(code + message)) {
    return new LdapError("unreachable", `The directory's certificate could not be verified${/ALTNAME|HOSTNAME/i.test(code + message) ? " (the name on it does not match the address)" : ""}. Paste the CA certificate that signed it, or use the name on the certificate.`);
  }
  if (/ECONNREFUSED|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|ENOTFOUND|timed out|timeout|socket disconnected|ECONNRESET/i.test(code + message)) {
    return new LdapError("unreachable", `Could not connect to the directory (${where}).`);
  }
  return new LdapError("unreachable", `The directory could not be used (${where}).`);
}

async function open(config: LdapConfig, server: DirectoryServer): Promise<Client> {
  assertEncrypted(config);
  const { secure, host, port } = server;
  const address = await resolveDirectoryHost(host);
  // Connect to the address that was checked, but verify the certificate against the NAME,
  // so a name that later resolves somewhere else cannot redirect the connection.
  const tlsOptions = { ca: config.caPem ? [config.caPem] : undefined, servername: isIP(host) ? undefined : host, rejectUnauthorized: true };
  const target = address.includes(":") ? `[${address}]` : address;
  const client = new Client({
    url: `${secure ? "ldaps" : "ldap"}://${target}:${port}`,
    connectTimeout: 5_000,
    timeout: 10_000,
    strictDN: true,
    ...(secure ? { tlsOptions } : {}),
  });
  if (!secure && config.startTls) {
    try {
      await client.startTLS(tlsOptions);
    } catch (error) {
      await client.unbind().catch(() => undefined);
      throw explain(error, `${host}:${port}`);
    }
  }
  return client;
}

const first = (value: unknown): string | null => {
  const item = Array.isArray(value) ? value[0] : value;
  if (typeof item === "string") return item.trim() || null;
  if (Buffer.isBuffer(item)) return item.toString("utf8").trim() || null;
  return null;
};

function toEntry(raw: Record<string, unknown>, config: LdapConfig): DirectoryEntry {
  const email = first(raw[config.emailAttribute])?.toLowerCase() ?? "";
  return {
    dn: String(raw.dn),
    email,
    name: first(raw[config.nameAttribute]),
    title: config.titleAttribute ? first(raw[config.titleAttribute]) : null,
    department: config.departmentAttribute ? first(raw[config.departmentAttribute]) : null,
    groups: null,
  };
}

/**
 * The groups `dn` is a direct member of (`member`, as in Active Directory and groupOfNames, or
 * `uniqueMember`), by searching under the group base. With `nestedGroups`, also the groups those are in
 * (up to 10 levels and 1000 groups; loops are harmless). Null if the
 * directory cannot answer, so that a hiccup never reads as "left every group".
 */
async function readGroups(client: Client, config: LdapConfig, dn: string): Promise<string[] | null> {
  if (!config.groupBase) return null;
  try {
    const parentsOf = async (child: string) => {
      const { searchEntries } = await client.search(config.groupBase as string, {
        scope: "sub",
        filter: `(|(member=${escapeFilterValue(child)})(uniqueMember=${escapeFilterValue(child)}))`,
        attributes: ["dn"],
        sizeLimit: 1000,
        timeLimit: 10,
        derefAliases: "never",
      });
      return searchEntries.map((entry) => String(entry.dn));
    };
    const found = new Set(await parentsOf(dn));
    if (config.nestedGroups) {
      let frontier = [...found];
      for (let depth = 0; depth < 10 && frontier.length && found.size < 1000; depth += 1) {
        const next: string[] = [];
        for (const group of frontier) {
          for (const parent of await parentsOf(group)) {
            if (!found.has(parent) && found.size < 1000) {
              found.add(parent);
              next.push(parent);
            }
          }
        }
        frontier = next;
      }
    }
    return [...found];
  } catch (error) {
    console.error(`[ldap] could not read groups: ${String((error as Error)?.message ?? error).split("\n")[0].slice(0, 160)}`);
    return null;
  }
}

const attributesOf = (config: LdapConfig) =>
  [config.emailAttribute, config.nameAttribute, config.titleAttribute, config.departmentAttribute].filter((name): name is string => Boolean(name));

/**
 * Opens a connection and binds as the service account. The caller must unbind.
 * With several servers listed, the next is tried when one cannot be reached (down, timing out, or with
 * a certificate that does not verify). A refused service-account password stops everything at once: the
 * same wrong password sent to every server would only risk locking that account.
 */
async function connectAsService(config: LdapConfig): Promise<Client> {
  assertEncrypted(config);
  let firstFailure: LdapError | null = null;
  for (const server of parseLdapUrls(config.url)) {
    let client: Client | null = null;
    try {
      client = await open(config, server);
      await client.bind(config.bindDn, validatePassword(config.bindPassword));
      return client;
    } catch (error) {
      await client?.unbind().catch(() => undefined);
      if (error instanceof InvalidCredentialsError || (error instanceof LdapError && error.kind === "bad_credentials")) {
        throw new LdapError("service_account", "The directory refused the service account's name or password.");
      }
      const failure = explain(error, `${server.host}:${server.port}`);
      if (failure.kind !== "unreachable" && failure.kind !== "blocked") throw failure; // a setting problem, not an outage
      firstFailure ??= failure;
    }
  }
  throw firstFailure ?? new LdapError("unreachable", "Could not connect to the directory.");
}

async function search(client: Client, config: LdapConfig, username: string): Promise<DirectoryEntry | null> {
  const name = validateUsername(username);
  try {
    const { searchEntries } = await client.search(config.userBase, {
      scope: "sub",
      filter: buildFilter(config.userFilter, name),
      attributes: attributesOf(config),
      sizeLimit: 3,
      timeLimit: 10,
      derefAliases: "never",
    });
    // Two people for one name is never "pick the first".
    if (searchEntries.length > 1) throw new LdapError("ambiguous", "More than one person in the directory matches that name.");
    return searchEntries.length === 1 ? toEntry(searchEntries[0] as Record<string, unknown>, config) : null;
  } catch (error) {
    // A filter or base the directory rejects is a configuration problem, not "no such person".
    if (error instanceof LdapError) throw error;
    throw new LdapError("config", `The directory could not run the search: ${String((error as Error)?.message ?? error).split("\n")[0].slice(0, 160)}`);
  }
}

/** Checks the settings work: reaches the directory, signs in the service account, finds the search base. */
export async function testConnection(config: LdapConfig): Promise<{ baseFound: boolean }> {
  const client = await connectAsService(config);
  try {
    await client.search(config.userBase, { scope: "base", filter: "(objectClass=*)", sizeLimit: 1, timeLimit: 10, attributes: ["dn"] });
    // The filter must at least be one the directory accepts.
    await search(client, config, "no-such-person-0000");
    return { baseFound: true };
  } catch (error) {
    if (error instanceof LdapError) throw error;
    throw new LdapError("config", "The search base was not found, or the service account may not read it.");
  } finally {
    await client.unbind().catch(() => undefined);
  }
}

/** Looks someone up, without checking a password. */
export async function findUser(config: LdapConfig, username: string): Promise<DirectoryEntry | null> {
  const client = await connectAsService(config);
  try {
    return await search(client, config, username);
  } finally {
    await client.unbind().catch(() => undefined);
  }
}

export type AuthResult = { ok: true; entry: DirectoryEntry } | { ok: false; reason: "not_found" | "bad_credentials" | "unavailable" | "ambiguous" | "no_email" };

/**
 * Signs someone in against the directory: find them with the service account, then bind
 * as them with the password they typed. The directory decides; nothing is stored.
 */
export async function authenticate(config: LdapConfig, username: string, password: string): Promise<AuthResult> {
  let pass: string;
  try {
    pass = validatePassword(password);
    validateUsername(username);
  } catch {
    return { ok: false, reason: "bad_credentials" };
  }
  let client: Client | null = null;
  try {
    client = await connectAsService(config);
    const entry = await search(client, config, username);
    if (!entry) return { ok: false, reason: "not_found" };
    if (!entry.email) return { ok: false, reason: "no_email" };
    entry.groups = await readGroups(client, config, entry.dn);
    try {
      // Same connection, bound again as the person: the server checks the password.
      await client.bind(entry.dn, pass);
    } catch (error) {
      if (error instanceof InvalidCredentialsError) return { ok: false, reason: "bad_credentials" };
      throw error;
    }
    return { ok: true, entry };
  } catch (error) {
    const failure = error instanceof LdapError ? error : explain(error, "during sign-in");
    if (failure.kind === "ambiguous") return { ok: false, reason: "ambiguous" };
    if (failure.kind !== "bad_credentials") console.error(`[ldap] sign-in could not be checked (${failure.kind}): ${failure.message}`);
    return { ok: false, reason: failure.kind === "bad_credentials" ? "bad_credentials" : "unavailable" };
  } finally {
    await client?.unbind().catch(() => undefined);
  }
}

/**
 * Looks several people up over one connection, for the background check that signs out people who have
 * left the directory. A name that matches two entries is left out of the answer (unknown, not "gone").
 * Any trouble reaching or reading the directory throws: a check that cannot be sure must not conclude anything.
 */
export async function lookupPeople(config: LdapConfig, usernames: string[]): Promise<Map<string, DirectoryEntry | null>> {
  const found = new Map<string, DirectoryEntry | null>();
  const client = await connectAsService(config);
  try {
    // The search base must still exist and be readable, or "nobody found" would just mean "cannot see".
    await client.search(config.userBase, { scope: "base", filter: "(objectClass=*)", sizeLimit: 1, timeLimit: 10, attributes: ["dn"] }).catch(() => {
      throw new LdapError("config", "The search base was not found, or the service account may not read it.");
    });
    for (const username of usernames) {
      try {
        found.set(username, await search(client, config, username));
      } catch (error) {
        if (error instanceof LdapError && error.kind === "ambiguous") continue;
        throw error;
      }
    }
    return found;
  } finally {
    await client.unbind().catch(() => undefined);
  }
}

/** For the "test a sign-in" button: the same, reporting the reason and what the directory holds. */
export async function checkUser(config: LdapConfig, username: string, password: string | null): Promise<{ entry: DirectoryEntry | null; passwordOk: boolean | null }> {
  const client = await connectAsService(config);
  try {
    const entry = await search(client, config, username);
    if (entry) entry.groups = await readGroups(client, config, entry.dn);
    if (!entry || password === null) return { entry, passwordOk: null };
    try {
      await client.bind(entry.dn, validatePassword(password));
      return { entry, passwordOk: true };
    } catch (error) {
      if (error instanceof InvalidCredentialsError || (error instanceof LdapError && error.kind === "bad_credentials")) return { entry, passwordOk: false };
      throw explain(error, "while checking the password");
    }
  } finally {
    await client.unbind().catch(() => undefined);
  }
}
