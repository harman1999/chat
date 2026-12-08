import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { api, clearAddressLimits, clearPasswordLimits, db, newIp, owner, request, unique, type Client } from "./helpers";

/**
 * SAML against Keycloak: a real identity provider written by someone else, so a shared misreading of the
 * specification between our own test provider and our consumer cannot hide. Slow (it pulls and starts Keycloak),
 * so it runs only when asked:
 *
 *   SAML_INTEROP=1 npm run test:integration -- saml-keycloak
 *
 * Needs Docker and the image quay.io/keycloak/keycloak:26.0.
 */
const ON = process.env.SAML_INTEROP === "1";

const NAME = "helix-keycloak-interop";
const IMAGE = "quay.io/keycloak/keycloak:26.0";
const PORT = 38000 + Math.floor(Math.random() * 1000);
const KC = `http://127.0.0.1:${PORT}`;
const DOMAIN = "interop.test.helix.invalid";

/** A tiny browser: keeps cookies per host and follows redirects by hand, so every hop can be looked at. */
class Browser {
  private jar = new Map<string, string>();
  private store(response: Response) {
    for (const line of response.headers.getSetCookie()) {
      const [pair] = line.split(";");
      const at = pair.indexOf("=");
      this.jar.set(pair.slice(0, at), pair.slice(at + 1));
    }
  }
  private cookies = () => [...this.jar].map(([k, v]) => `${k}=${v}`).join("; ");
  async get(url: string, hops = 8): Promise<{ url: string; html: string }> {
    for (let i = 0; i < hops; i += 1) {
      const response = await fetch(url, { redirect: "manual", headers: { cookie: this.cookies() } });
      this.store(response);
      const next = response.headers.get("location");
      if (response.status >= 300 && response.status < 400 && next) { url = new URL(next, url).toString(); continue; }
      return { url, html: await response.text() };
    }
    throw new Error("too many redirects");
  }
  async post(url: string, fields: Record<string, string>): Promise<{ url: string; html: string }> {
    const response = await fetch(url, {
      method: "POST", redirect: "manual",
      headers: { cookie: this.cookies(), "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(fields).toString(),
    });
    this.store(response);
    const next = response.headers.get("location");
    if (response.status >= 300 && response.status < 400 && next) return this.get(new URL(next, url).toString());
    return { url, html: await response.text() };
  }
}

const decode = (text: string) => text.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#x2F;/g, "/").replace(/&#61;/g, "=").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
/** The first form on a page: where it goes, and every field in it. */
function formOf(html: string): { action: string; fields: Record<string, string> } {
  const form = /<form[^>]*>/i.exec(html);
  if (!form) throw new Error(`no form on the page: ${html.slice(0, 200)}`);
  const action = decode(/action="([^"]*)"/i.exec(form[0])?.[1] ?? "");
  const fields: Record<string, string> = {};
  for (const input of html.matchAll(/<input[^>]*>/gi)) {
    const name = /name="([^"]*)"/i.exec(input[0])?.[1];
    if (name) fields[name] = decode(/value="([^"]*)"/i.exec(input[0])?.[1] ?? "");
  }
  return { action, fields };
}

const pem = (b64: string) => `-----BEGIN CERTIFICATE-----\n${b64.match(/.{1,64}/g)!.join("\n")}\n-----END CERTIFICATE-----`;

describe.skipIf(!ON)("SAML with Keycloak", () => {
  let boss: Client;
  let sp: { entityId: string; acsUrl: string };
  let token = "";
  let workdir = "";
  let clientUuid = "";
  const admin = async (method: string, path: string, body?: unknown) => {
    const response = await fetch(`${KC}/admin/realms${path}`, {
      method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, data: response.headers.get("content-type")?.includes("json") ? await response.json() : await response.text() };
  };

  beforeAll(async () => {
    workdir = mkdtempSync(join(tmpdir(), "kc-"));
    execFileSync("docker", ["rm", "-f", NAME], { stdio: "ignore" });
    // Plain http inside this machine: Node's fetch cannot be told to trust a certificate made for one run, and the
    // https rule for the sign-in address is covered elsewhere (it is checked when the setting is saved).
    execFileSync("docker", ["run", "-d", "--name", NAME, "-p", `127.0.0.1:${PORT}:8080`,
      "-e", "KC_BOOTSTRAP_ADMIN_USERNAME=admin", "-e", "KC_BOOTSTRAP_ADMIN_PASSWORD=admin-interop-1", IMAGE, "start-dev"], { stdio: "ignore" });
    let up = false;
    for (let i = 0; i < 150 && !up; i += 1) {
      try { execFileSync("curl", ["-sf", "-o", "/dev/null", `${KC}/realms/master`]); up = true; } catch { await new Promise((r) => setTimeout(r, 2000)); }
    }
    if (!up) throw new Error(`Keycloak did not start: ${execFileSync("docker", ["logs", "--tail", "20", NAME]).toString()}`);
    const grant = await fetch(`${KC}/realms/master/protocol/openid-connect/token`, {
      method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: "admin-cli", grant_type: "password", username: "admin", password: "admin-interop-1" }),
    });
    token = (await grant.json()).access_token;
    expect(token).toBeTruthy();

    boss = await owner();
    sp = (await boss.get("/admin/saml")).data.sp;
    await db().query(`DELETE FROM saml_providers`);

    expect((await admin("POST", "", { realm: "helix", enabled: true })).status).toBe(201);
    const made = await admin("POST", "/helix/clients", {
      clientId: sp.entityId, protocol: "saml", enabled: true, redirectUris: [sp.acsUrl], baseUrl: sp.acsUrl,
      attributes: {
        saml_assertion_consumer_url_post: sp.acsUrl, "saml.force.post.binding": "true", "saml.client.signature": "false",
        "saml.server.signature": "false", "saml.assertion.signature": "true", saml_name_id_format: "email",
      },
      protocolMappers: [
        { name: "email", protocol: "saml", protocolMapper: "saml-user-property-mapper", config: { "user.attribute": "email", "attribute.name": "email", "attribute.nameformat": "Basic" } },
        { name: "name", protocol: "saml", protocolMapper: "saml-user-property-mapper", config: { "user.attribute": "firstName", "attribute.name": "name", "attribute.nameformat": "Basic" } },
      ],
    });
    expect(made.status, JSON.stringify(made.data)).toBe(201);
    clientUuid = ((await admin("GET", `/helix/clients?clientId=${encodeURIComponent(sp.entityId)}`)).data as { id: string }[])[0].id;
  }, 300_000);

  afterAll(async () => {
    execFileSync("docker", ["rm", "-f", NAME], { stdio: "ignore" });
    if (workdir) rmSync(workdir, { recursive: true, force: true });
    await db().query(`DELETE FROM saml_providers`);
    await db().query(`DELETE FROM sso_identities WHERE issuer LIKE '%/realms/helix'`);
    await db().query(`DELETE FROM users WHERE email LIKE '%@${DOMAIN}'`);
  });

  const person = async () => {
    const email = `${unique("kc")}@${DOMAIN}`;
    const password = `Interop-${unique("pw")}-9`;
    const made = await admin("POST", "/helix/users", {
      username: email, email, firstName: "Interop Person", lastName: "Keycloak", enabled: true, emailVerified: true,
      credentials: [{ type: "password", value: password, temporary: false }],
    });
    expect(made.status, JSON.stringify(made.data)).toBe(201);
    return { email, password };
  };

  /** Points Helix at the realm as it is right now (its certificate, address and name). */
  const connect = async (over: Record<string, unknown> = {}) => {
    const descriptor = await (await fetch(`${KC}/realms/helix/protocol/saml/descriptor`)).text();
    const entityId = /entityID="([^"]+)"/.exec(descriptor)![1];
    const sso = [...descriptor.matchAll(/<(?:md:)?SingleSignOnService[^>]*>/g)].map((m) => m[0]).find((tag) => tag.includes("HTTP-Redirect"))!;
    const ssoUrl = /Location="([^"]+)"/.exec(sso)![1];
    const certs = [...descriptor.matchAll(/<(?:dsig:|ds:)?X509Certificate>([^<]+)</g)].map((m) => pem(m[1].trim()));
    const reply = await boss.put("/admin/saml", {
      enabled: true, label: "Keycloak", idpEntityId: entityId, ssoUrl: "https://placeholder.test.helix.invalid/sso", idpCerts: [...new Set(certs)],
      emailAttribute: "email", nameAttribute: "name", allowedDomains: [DOMAIN], autoCreate: true, enforced: false, ...over,
    });
    expect(reply.status, JSON.stringify(reply.data)).toBe(200);
    await db().query(`UPDATE saml_providers SET sso_url = $1`, [ssoUrl]);
    return entityId;
  };

  /** The whole journey of a person: Helix → Keycloak login page → Keycloak's answer → Helix. */
  const signIn = async (who: { email: string; password: string }) => {
    const start = await api("GET", "/auth/saml/start?next=/workspace", { ip: newIp() });
    expect(start.status).toBe(307);
    const relay = new URL(start.headers.get("location") as string).searchParams.get("RelayState") as string;
    const browser = new Browser();
    const login = await browser.get(start.headers.get("location") as string);
    const form = formOf(login.html);
    const answered = await browser.post(form.action, { ...form.fields, username: who.email, password: who.password });
    const back = formOf(answered.html);
    const delivered = await request("POST", "/api/v1/auth/saml/acs", {
      raw: new URLSearchParams({ SAMLResponse: back.fields.SAMLResponse, RelayState: back.fields.RelayState ?? relay }).toString(),
      headers: { "content-type": "application/x-www-form-urlencoded" }, cookie: `helix_saml=${relay}`, origin: KC, ip: newIp(),
    });
    return { delivered, saml: back.fields.SAMLResponse };
  };
  const sessionOf = (reply: { setCookie: string }) => reply.setCookie.match(/helix_session=([^;,\s]+)/)?.[0] ?? "";
  const asClient = (cookie: string) => ({ cookie });

  beforeAll(async () => { await clearAddressLimits(); await clearPasswordLimits(); });

  const setClient = async (attributes: Record<string, string>) => {
    const current = (await admin("GET", `/helix/clients/${clientUuid}`)).data as { attributes: Record<string, string> };
    const put = await admin("PUT", `/helix/clients/${clientUuid}`, { ...current, attributes: { ...current.attributes, ...attributes } });
    expect(put.status, JSON.stringify(put.data)).toBe(204);
  };

  const cases: { name: string; attributes: Record<string, string> }[] = [
    { name: "assertion signed (Keycloak's default)", attributes: { "saml.server.signature": "false", "saml.assertion.signature": "true", "saml.signature.algorithm": "RSA_SHA256", saml_name_id_format: "email" } },
    { name: "whole response signed, assertion unsigned", attributes: { "saml.server.signature": "true", "saml.assertion.signature": "false", "saml.signature.algorithm": "RSA_SHA256", saml_name_id_format: "email" } },
    { name: "both signed", attributes: { "saml.server.signature": "true", "saml.assertion.signature": "true", "saml.signature.algorithm": "RSA_SHA256", saml_name_id_format: "email" } },
    { name: "RSA-SHA512 signatures", attributes: { "saml.server.signature": "false", "saml.assertion.signature": "true", "saml.signature.algorithm": "RSA_SHA512", saml_name_id_format: "email" } },
    { name: "a persistent (opaque) name identifier", attributes: { "saml.server.signature": "false", "saml.assertion.signature": "true", "saml.signature.algorithm": "RSA_SHA256", saml_name_id_format: "persistent" } },
  ];

  for (const c of cases) {
    it(`signs a person in when Keycloak sends: ${c.name}`, async () => {
      await setClient(c.attributes);
      await connect();
      const who = await person();
      const { delivered } = await signIn(who);
      const location = new URL(delivered.headers.get("location") as string, "http://x");
      expect(location.searchParams.get("sso_error"), `Helix refused: ${location}`).toBeNull();
      const cookie = sessionOf(delivered);
      expect(cookie, "a session must start").not.toBe("");
      const me = await request("GET", "/api/v1/auth/me", asClient(cookie));
      expect(JSON.stringify(me.data).toLowerCase()).toContain(who.email.toLowerCase());
    }, 90_000);
  }

  it("does not sign a stranger in: a wrong password gets no assertion at all", async () => {
    await setClient(cases[0].attributes);
    await connect();
    const who = await person();
    const start = await api("GET", "/auth/saml/start", { ip: newIp() });
    const browser = new Browser();
    const login = await browser.get(start.headers.get("location") as string);
    const form = formOf(login.html);
    const answered = await browser.post(form.action, { ...form.fields, username: who.email, password: "not-the-password" });
    expect(answered.html).not.toContain("SAMLResponse");
  }, 60_000);

  it("refuses a response from a realm whose certificate it was not told about", async () => {
    await setClient(cases[0].attributes);
    // Keep the right address but trust only a different certificate: the genuine signature must now fail.
    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=someone-else", "-keyout", join(workdir, "other.key"), "-out", join(workdir, "other.crt")], { stdio: "ignore" });
    const other = readFileSync(join(workdir, "other.crt"), "utf8");
    await connect({ idpCerts: [other] });
    const who = await person();
    const { delivered } = await signIn(who);
    expect(sessionOf(delivered), "no session may start").toBe("");
    expect(new URL(delivered.headers.get("location") as string, "http://x").searchParams.get("sso_error")).toBe("failed");
  }, 90_000);
});
