import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { base32Decode, hotp } from "@server/lib/totp";
import { api, clearSecurityCounters, createUser, db, request, type Client, type TestUser } from "./helpers";
import { SoftwareAuthenticator } from "./software-authenticator";

const nowStep = () => Math.floor(Date.now() / 1000 / 30);
const login = (user: TestUser) => api("POST", "/auth/login", { body: { email: user.email, password: user.password }, ip: user.ip });
const hasSession = (reply: { setCookie: string }) => /helix_session=[^;,\s]+/.test(reply.setCookie);

async function addPasskey(user: TestUser, client: Client, device = new SoftwareAuthenticator()) {
  const options = await client.post("/users/me/passkeys/options", { password: user.password });
  const saved = await client.post("/users/me/passkeys", { name: "Mine", response: device.register(options.data) });
  expect(saved.status).toBe(201);
  return device;
}
async function addApp(user: TestUser, client: Client) {
  const setup = await client.post("/users/me/two-factor/setup", { password: user.password });
  const step = nowStep();
  expect((await client.post("/users/me/two-factor/enable", { code: hotp(base32Decode(setup.data.secret), step) })).status).toBe(200);
  return { secret: setup.data.secret as string, step };
}

/** Registers a passkey in the middle of signing in, as the browser would. */
async function enrolDuringSignIn(challenge: string, ip: string, device = new SoftwareAuthenticator(), over: Record<string, unknown> = {}) {
  const options = await api("POST", "/auth/two-factor/passkey-enrol/options", { body: { challenge }, ip });
  expect(options.status, JSON.stringify(options.data)).toBe(200);
  return api("POST", "/auth/two-factor/passkey-enrol/finish", { body: { challenge, name: "This device", response: device.register(options.data, over) }, ip });
}

describe("requiring passkeys", () => {
  let admin: Client;
  let adminUser: TestUser;
  const require = async (on: boolean) => {
    const reply = await admin.patch("/admin/settings", { passkeysRequired: on });
    expect(reply.status, JSON.stringify(reply.data)).toBe(204);
  };
  const clear = () => db().query(`UPDATE workspaces SET settings = settings - 'passkeysRequired' - 'twoFactorRequired'`);

  beforeEach(clearSecurityCounters);
  beforeAll(async () => {
    adminUser = await createUser("admin");
    admin = await adminUser.signIn();
  });
  afterAll(async () => {
    await clear();
    await clearSecurityCounters();
  });

  it("cannot be turned on by an administrator who has no passkey (it would lock them out)", async () => {
    const refused = await admin.patch("/admin/settings", { passkeysRequired: true });
    expect(refused.status).toBe(409);
    expect(refused.data.code).toBe("enrol_passkey_first");
    await addPasskey(adminUser, admin);
  });

  it("is for people who manage settings", async () => {
    const member = await (await createUser("member")).signIn();
    expect((await member.patch("/admin/settings", { passkeysRequired: true })).status).toBe(403);
  });

  describe("when it is on", () => {
    beforeEach(async () => {
      await clear();
      await require(true);
    });

    it("sends someone with nothing set up to add a passkey, and lets them in only once they have", async () => {
      const person = await createUser("member");
      const first = await login(person);
      expect(first.status).toBe(403);
      expect(first.data).toMatchObject({ code: "two_factor_setup_required", passkeyOnly: true });
      expect(hasSession(first)).toBe(false);

      const done = await enrolDuringSignIn(first.data.challenge, person.ip);
      expect(done.status).toBe(200);
      expect(hasSession(done)).toBe(true);
      expect(done.data.recoveryCodes).toHaveLength(10);
      expect(done.data.user.email).toBe(person.email);

      // Next time it is an ordinary second step.
      expect((await login(person)).data.code).toBe("two_factor_required");
    });

    it("makes someone with an app prove the code first, and only then asks for the passkey", async () => {
      const person = await createUser("member");
      await clear(); // the app is set up before the requirement came in
      const { secret, step } = await addApp(person, await person.signIn());
      await require(true);

      const first = await login(person);
      expect(first.data.code).toBe("two_factor_required");
      // The challenge for a code cannot be used to add a passkey: the password alone is not enough here.
      const early = await api("POST", "/auth/two-factor/passkey-enrol/options", { body: { challenge: first.data.challenge }, ip: person.ip });
      expect(early.status).toBe(401);

      const verified = await api("POST", "/auth/two-factor/verify", { body: { challenge: first.data.challenge, code: hotp(base32Decode(secret), step + 1) }, ip: person.ip });
      expect(verified.status).toBe(403);
      expect(verified.data).toMatchObject({ code: "two_factor_setup_required", passkeyOnly: true });
      expect(hasSession(verified)).toBe(false);

      const done = await enrolDuringSignIn(verified.data.challenge, person.ip);
      expect(done.status).toBe(200);
      expect(hasSession(done)).toBe(true);
      expect(done.data.recoveryCodes).toEqual([]); // they already have theirs
    });

    it("works once: the sign-in challenge cannot add a second passkey", async () => {
      const person = await createUser("member");
      const first = await login(person);
      await enrolDuringSignIn(first.data.challenge, person.ip);
      const again = await api("POST", "/auth/two-factor/passkey-enrol/options", { body: { challenge: first.data.challenge }, ip: person.ip });
      expect(again.status).toBe(401);
    });

    it.each([
      ["made for another site", { origin: "https://evil.example" }],
      ["not verified by the device", { userVerified: false }],
    ])("refuses a passkey %s, and starts no session", async (_label, over) => {
      const person = await createUser("member");
      const first = await login(person);
      const options = await api("POST", "/auth/two-factor/passkey-enrol/options", { body: { challenge: first.data.challenge }, ip: person.ip });
      const bad = await api("POST", "/auth/two-factor/passkey-enrol/finish", {
        body: { challenge: first.data.challenge, name: "x", response: new SoftwareAuthenticator().register(options.data, over) },
        ip: person.ip,
      });
      expect(bad.status).toBe(400);
      expect(hasSession(bad)).toBe(false);
      expect((await db().query(`SELECT 1 FROM user_passkeys WHERE user_id = $1`, [person.id])).rowCount).toBe(0);
    });

    it("cannot remove the last passkey, but can once there is another", async () => {
      const person = await createUser("member");
      // Sign-in is blocked until a passkey exists, so make one the way a person would.
      const first = await login(person);
      const done = await enrolDuringSignIn(first.data.challenge, person.ip);
      const session = done.setCookie.match(/helix_session=[^;,\s]+/)?.[0] as string;
      const listed = await request("GET", "/api/v1/users/me/passkeys", { cookie: session, ip: person.ip });
      const id = listed.data[0].id;
      const refused = await request("DELETE", `/api/v1/users/me/passkeys/${id}`, { body: { password: person.password }, cookie: session, ip: person.ip });
      expect(refused.status).toBe(403);
      expect(refused.data.code).toBe("required_by_workspace");

      const options = await request("POST", "/api/v1/users/me/passkeys/options", { body: { password: person.password }, cookie: session, ip: person.ip });
      await request("POST", "/api/v1/users/me/passkeys", { body: { name: "Second", response: new SoftwareAuthenticator().register(options.data) }, cookie: session, ip: person.ip });
      const now = await request("DELETE", `/api/v1/users/me/passkeys/${id}`, { body: { password: person.password }, cookie: session, ip: person.ip });
      expect(now.status).toBe(204);
    });

    it("does not get in the way of signing in with a passkey alone", async () => {
      const person = await createUser("member");
      const first = await login(person);
      const device = new SoftwareAuthenticator();
      await enrolDuringSignIn(first.data.challenge, person.ip, device);
      const begin = await api("POST", "/auth/passkey/options");
      const signed = await api("POST", "/auth/passkey/verify", { body: { token: begin.data.token, response: device.sign(begin.data.options) } });
      expect(signed.status).toBe(200);
    });

    it("also counts as the required two-factor", async () => {
      const person = await createUser("member");
      expect((await login(person)).data.code).toBe("two_factor_setup_required");
      await clear();
      await admin.patch("/admin/settings", { twoFactorRequired: true });
      const plain = await login(person);
      expect(plain.data.code).toBe("two_factor_setup_required");
      expect(plain.data.passkeyOnly).toBeUndefined(); // an app is allowed when only two-factor is required
    });
  });

  describe("when only two-factor is required", () => {
    beforeEach(async () => {
      await clear();
      await admin.patch("/admin/settings", { twoFactorRequired: true });
    });

    it("lets the person choose a passkey instead of an app", async () => {
      const person = await createUser("member");
      const first = await login(person);
      expect(first.data.code).toBe("two_factor_setup_required");
      const done = await enrolDuringSignIn(first.data.challenge, person.ip);
      expect(done.status).toBe(200);
      expect(hasSession(done)).toBe(true);
      expect((await login(person)).data.code).toBe("two_factor_required");
    });
  });
});
