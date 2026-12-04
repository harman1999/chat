import { afterAll, describe, expect, it } from "vitest";
import { api, Client, clearSecurityCounters, createUser, db, owner, request, type TestUser } from "./helpers";
import { SoftwareAuthenticator } from "./software-authenticator";

/** Adds a passkey through the settings routes, like the browser would. */
async function addPasskey(user: TestUser, client: Client, name = "Test device", device = new SoftwareAuthenticator()) {
  const options = await client.post("/users/me/passkeys/options", { password: user.password });
  expect(options.status).toBe(200);
  const saved = await client.post("/users/me/passkeys", { name, response: device.register(options.data) });
  expect(saved.status).toBe(201);
  return { device, saved: saved.data as { passkey: { id: string; name: string }; recoveryCodes?: string[] } };
}

/** Signs in with nothing but the passkey. */
async function passkeyLogin(device: SoftwareAuthenticator, extra: Record<string, unknown> = {}, sign: Parameters<SoftwareAuthenticator["sign"]>[1] = {}) {
  const begin = await api("POST", "/auth/passkey/options");
  expect(begin.status).toBe(200);
  return api("POST", "/auth/passkey/verify", { body: { token: begin.data.token, response: device.sign(begin.data.options, sign), ...extra } });
}

const password = (user: TestUser) => api("POST", "/auth/login", { body: { email: user.email, password: user.password }, ip: user.ip });

describe("passkeys", () => {
  afterAll(clearSecurityCounters);

  describe("adding one", () => {
    it("needs the password, then asks the device for a verified, discoverable key", async () => {
      const user = await createUser("member");
      const client = await user.signIn();
      expect((await client.post("/users/me/passkeys/options", { password: "wrong-password-xx" })).status).toBe(403);
      const options = await client.post("/users/me/passkeys/options", { password: user.password });
      expect(options.status).toBe(200);
      expect(options.data.rp.id).toBe("localhost");
      expect(options.data.challenge).toMatch(/^[A-Za-z0-9_-]{20,}$/);
      expect(options.data.authenticatorSelection).toMatchObject({ residentKey: "required", userVerification: "required" });
      expect(options.data.attestation).toBe("none");
    });

    it("stores only the public key, lists it by name, and gives recovery codes with the FIRST second factor", async () => {
      const user = await createUser("member");
      const client = await user.signIn();
      const { saved, device } = await addPasskey(user, client, "My laptop");
      expect(saved.recoveryCodes).toHaveLength(10);
      expect(saved.passkey.name).toBe("My laptop");

      const row = (await db().query(`SELECT public_key, counter FROM user_passkeys WHERE id = $1`, [device.id])).rows[0];
      expect(Buffer.isBuffer(row.public_key)).toBe(true);
      expect(JSON.stringify(await client.get("/users/me/passkeys"))).not.toContain("public_key");
      const listed = (await client.get("/users/me/passkeys")).data as { id: string; name: string }[];
      expect(listed.map((item) => item.name)).toEqual(["My laptop"]);
      expect(await client.get("/users/me/two-factor")).toMatchObject({ data: { enabled: true, totp: false, passkeys: 1, recoveryCodesLeft: 10 } });

      const second = await addPasskey(user, client, "My phone");
      expect(second.saved.recoveryCodes).toBeUndefined(); // already has codes
    });

    it("does not offer to add a key the person already has", async () => {
      const user = await createUser("member");
      const client = await user.signIn();
      const { device } = await addPasskey(user, client);
      const options = await client.post("/users/me/passkeys/options", { password: user.password });
      expect(options.data.excludeCredentials.map((item: { id: string }) => item.id)).toContain(device.id);
      expect((await client.post("/users/me/passkeys", { name: "Again", response: device.register(options.data) })).status).toBe(409);
    });

    it.each([
      ["a response made for another site", { origin: "https://evil.example" }],
      ["a device that did not verify the person", { userVerified: false }],
      ["a response for another relying-party id", { rpId: "evil.example" }],
    ])("refuses %s", async (_label, options) => {
      const user = await createUser("member");
      const client = await user.signIn();
      const begin = await client.post("/users/me/passkeys/options", { password: user.password });
      const reply = await client.post("/users/me/passkeys", { name: "Bad", response: new SoftwareAuthenticator().register(begin.data, options) });
      expect(reply.status).toBe(400);
      expect(reply.data.code).toBe("invalid_passkey");
      expect(await client.get("/users/me/passkeys")).toMatchObject({ data: [] });
    });

    it("works once per challenge — a replayed registration is refused", async () => {
      const user = await createUser("member");
      const client = await user.signIn();
      const begin = await client.post("/users/me/passkeys/options", { password: user.password });
      const body = { name: "Once", response: new SoftwareAuthenticator().register(begin.data) };
      expect((await client.post("/users/me/passkeys", body)).status).toBe(201);
      expect((await client.post("/users/me/passkeys", body)).status).toBe(400);
    });

    it("cannot be added without a challenge having been asked for", async () => {
      const user = await createUser("member");
      const client = await user.signIn();
      const fake = new SoftwareAuthenticator().register({ challenge: "AAAAAAAAAAAAAAAAAAAAAA", user: { id: "x" } });
      expect((await client.post("/users/me/passkeys", { name: "Sneaky", response: fake })).status).toBe(400);
    });

    it("needs a signed-in person", async () => {
      expect((await api("POST", "/users/me/passkeys/options", { body: { password: "x" } })).status).toBe(401);
      expect((await api("GET", "/users/me/passkeys")).status).toBe(401);
    });
  });

  describe("signing in with a passkey alone", () => {
    it("gives a session, with no password and no code", async () => {
      const user = await createUser("member");
      const { device } = await addPasskey(user, await user.signIn());
      const reply = await passkeyLogin(device);
      expect(reply.status).toBe(200);
      expect(reply.data.user.email).toBe(user.email);
      expect(reply.cookie).toMatch(/^helix_session=./);
      expect((await api("GET", "/auth/me", { cookie: reply.cookie })).status).toBe(200);
      const row = (await db().query(`SELECT counter, last_used_at FROM user_passkeys WHERE id = $1`, [device.id])).rows[0];
      expect(Number(row.counter)).toBe(device.counter);
      expect(row.last_used_at).not.toBeNull();
    });

    it("honours 'keep me signed in'", async () => {
      const user = await createUser("member");
      const { device } = await addPasskey(user, await user.signIn());
      const off = await passkeyLogin(device, { remember: false });
      expect(off.setCookie).not.toMatch(/Max-Age|Expires/i);
      const on = await passkeyLogin(device);
      expect(on.setCookie).toMatch(/Max-Age|Expires/i);
    });

    it("names nobody when asked for options — every caller gets the same kind of answer", async () => {
      const a = await api("POST", "/auth/passkey/options");
      const b = await api("POST", "/auth/passkey/options");
      expect(a.data.options.allowCredentials ?? []).toEqual([]);
      expect(a.data.options.challenge).not.toBe(b.data.options.challenge);
      expect(a.data.options.userVerification).toBe("required");
    });

    it("works once per challenge — a captured response cannot be replayed", async () => {
      const user = await createUser("member");
      const { device } = await addPasskey(user, await user.signIn());
      const begin = await api("POST", "/auth/passkey/options");
      const body = { token: begin.data.token, response: device.sign(begin.data.options) };
      expect((await api("POST", "/auth/passkey/verify", { body })).status).toBe(200);
      const replay = await api("POST", "/auth/passkey/verify", { body });
      expect(replay.status).toBe(401);
      expect(replay.data.code).toBe("challenge_expired");
    });

    it("refuses every kind of bad response with the same answer", async () => {
      const user = await createUser("member");
      const other = await createUser("member");
      const { device } = await addPasskey(user, await user.signIn());
      const { device: otherDevice } = await addPasskey(other, await other.signIn());

      const attempts: [string, () => Promise<{ status: number; data: any }>][] = [
        ["signed by a different key", () => passkeyLogin(device, {}, { signWith: SoftwareAuthenticator.impostorKey() })],
        ["from another site", () => passkeyLogin(device, {}, { origin: "https://evil.example" })],
        ["without user verification", () => passkeyLogin(device, {}, { userVerified: false })],
        ["for an unknown passkey", () => passkeyLogin(new SoftwareAuthenticator(), {})],
        ["claiming to belong to someone else", async () => {
          const impostor = new SoftwareAuthenticator(otherDevice.userHandle);
          Object.defineProperty(impostor, "credentialId", { value: device.credentialId });
          return passkeyLogin(impostor, {});
        }],
      ];
      for (const [label, attempt] of attempts) {
        const reply = await attempt();
        expect(reply.status, label).toBe(401);
        expect(reply.data.code, label).toBe("invalid_passkey");
        expect(reply.data.message, label).toBe("That passkey could not be used to sign in.");
      }
      expect((await passkeyLogin(device)).status).toBe(200); // the real one still works afterwards
    });

    it("refuses a made-up or expired challenge", async () => {
      const user = await createUser("member");
      const { device } = await addPasskey(user, await user.signIn());
      const begin = await api("POST", "/auth/passkey/options");
      const reply = await api("POST", "/auth/passkey/verify", { body: { token: "not-a-token", response: device.sign(begin.data.options) } });
      expect(reply.status).toBe(401);
      expect(reply.data.code).toBe("challenge_expired");
    });

    it("refuses a counter that goes backwards — a sign the key was cloned", async () => {
      const user = await createUser("member");
      const { device } = await addPasskey(user, await user.signIn());
      expect((await passkeyLogin(device, {}, { counter: 50 })).status).toBe(200);
      const cloned = await passkeyLogin(device, {}, { counter: 10 });
      expect(cloned.status).toBe(401);
      expect((await passkeyLogin(device, {}, { counter: 51 })).status).toBe(200);
    });

    it("does not let a deactivated account in", async () => {
      const boss = await owner();
      const user = await createUser("member");
      const { device } = await addPasskey(user, await user.signIn());
      await boss.put(`/admin/users/${user.id}/status`, { status: "deactivated" });
      const reply = await passkeyLogin(device);
      expect(reply.status).toBe(403);
      expect(reply.data.code).toBe("account_deactivated");
      expect(reply.cookie).toBe("");
    });

    it("stops working where single sign-on is required — for everyone but the owner, like passwords", async () => {
      const member = await createUser("member");
      const { device } = await addPasskey(member, await member.signIn());
      const workspace = (await db().query(`SELECT id FROM workspaces LIMIT 1`)).rows[0].id;
      await db().query(
        `INSERT INTO sso_providers (workspace_id, enabled, enforced, issuer, client_id) VALUES ($1, true, true, 'https://idp.example', 'x')
         ON CONFLICT (workspace_id) DO UPDATE SET enabled = true, enforced = true`,
        [workspace],
      );
      try {
        const reply = await passkeyLogin(device);
        expect(reply.status).toBe(403);
        expect(reply.data.code).toBe("sso_required");
      } finally {
        await db().query(`DELETE FROM sso_providers WHERE workspace_id = $1`, [workspace]);
      }
      expect((await passkeyLogin(device)).status).toBe(200);
    });
  });

  describe("as the second step after a password", () => {
    it("is offered to people who have one, and gives no session until it is used", async () => {
      const user = await createUser("member");
      const { device } = await addPasskey(user, await user.signIn());
      const first = await password(user);
      expect(first.status).toBe(403);
      expect(first.data.code).toBe("two_factor_required");
      expect(first.data.methods).toEqual({ totp: false, passkey: true });
      expect(first.cookie).toBe("");

      const options = await api("POST", "/auth/two-factor/passkey/options", { body: { challenge: first.data.challenge }, ip: user.ip });
      expect(options.status).toBe(200);
      expect(options.data.allowCredentials.map((item: { id: string }) => item.id)).toEqual([device.id]);
      const done = await api("POST", "/auth/two-factor/passkey/verify", { body: { challenge: first.data.challenge, response: device.sign(options.data) }, ip: user.ip });
      expect(done.status).toBe(200);
      expect(done.cookie).toMatch(/^helix_session=./);
      expect((await api("GET", "/auth/me", { cookie: done.cookie })).status).toBe(200);
    });

    it("uses each challenge once and ends the sign-in after five wrong tries", async () => {
      const user = await createUser("member");
      const { device } = await addPasskey(user, await user.signIn());
      const { data } = await password(user);
      const ask = () => api("POST", "/auth/two-factor/passkey/options", { body: { challenge: data.challenge }, ip: user.ip });
      for (let i = 0; i < 5; i++) {
        const options = await ask();
        const wrong = await api("POST", "/auth/two-factor/passkey/verify", {
          body: { challenge: data.challenge, response: device.sign(options.data, { signWith: SoftwareAuthenticator.impostorKey() }) }, ip: user.ip,
        });
        expect(wrong.status).toBe(401);
      }
      const late = await ask();
      expect(late.status).toBe(401);
      expect(late.data.code).toBe("challenge_expired");
    });

    it("accepts only the person's OWN passkey — someone else's valid one is no help", async () => {
      const user = await createUser("member");
      const other = await createUser("member");
      await addPasskey(user, await user.signIn());
      const { device: theirs } = await addPasskey(other, await other.signIn());
      const { data } = await password(user);
      const options = await api("POST", "/auth/two-factor/passkey/options", { body: { challenge: data.challenge }, ip: user.ip });
      const reply = await api("POST", "/auth/two-factor/passkey/verify", { body: { challenge: data.challenge, response: theirs.sign(options.data) }, ip: user.ip });
      expect(reply.status).toBe(401);
      expect(reply.cookie).toBe("");
    });

    it("cannot be answered without first asking for the challenge", async () => {
      const user = await createUser("member");
      const { device } = await addPasskey(user, await user.signIn());
      const { data } = await password(user);
      const reply = await api("POST", "/auth/two-factor/passkey/verify", { body: { challenge: data.challenge, response: device.sign({ challenge: "AAAAAAAAAAAAAAAAAAAAAA" }) }, ip: user.ip });
      expect(reply.status).toBe(400);
    });

    it("is not offered to someone with no passkey", async () => {
      const user = await createUser("member");
      await (async () => {
        const client = await user.signIn();
        const setup = await client.post("/users/me/two-factor/setup", { password: user.password });
        const { hotp, base32Decode } = await import("@server/lib/totp");
        await client.post("/users/me/two-factor/enable", { code: hotp(base32Decode(setup.data.secret), Math.floor(Date.now() / 30000)) });
      })();
      const { data } = await password(user);
      expect(data.methods).toEqual({ totp: true, passkey: false });
      expect((await api("POST", "/auth/two-factor/passkey/options", { body: { challenge: data.challenge }, ip: user.ip })).data.code).toBe("no_passkey");
    });
  });

  describe("removing one", () => {
    it("needs the password; with the last factor gone, the recovery codes go too", async () => {
      const user = await createUser("member");
      const client = await user.signIn();
      const { saved } = await addPasskey(user, client);
      const id = saved.passkey.id;
      expect((await client.delete(`/users/me/passkeys/${id}`)).status).toBe(400); // no password given
      const wrong = await request("DELETE", `/api/v1/users/me/passkeys/${id}`, { body: { password: "wrong-password-xx" }, cookie: client.cookie, ip: client.ip });
      expect(wrong.status).toBe(403);
      const ok = await request("DELETE", `/api/v1/users/me/passkeys/${id}`, { body: { password: user.password }, cookie: client.cookie, ip: client.ip });
      expect(ok.status).toBe(204);
      expect(await client.get("/users/me/two-factor")).toMatchObject({ data: { enabled: false, passkeys: 0, recoveryCodesLeft: 0 } });
      expect((await password(user)).status).toBe(200); // password alone again
    });

    it("cannot touch someone else's passkey", async () => {
      const mine = await createUser("member");
      const theirs = await createUser("member");
      const theirSession = await theirs.signIn(); // before they have a passkey: afterwards a password alone would not be enough
      const { saved } = await addPasskey(theirs, theirSession);
      const client = await mine.signIn();
      const reply = await request("DELETE", `/api/v1/users/me/passkeys/${saved.passkey.id}`, { body: { password: mine.password }, cookie: client.cookie, ip: client.ip });
      expect(reply.status).toBe(404);
      expect((await request("PATCH", `/api/v1/users/me/passkeys/${saved.passkey.id}`, { body: { name: "Hijacked" }, cookie: client.cookie, ip: client.ip })).status).toBe(404);
      expect(((await theirSession.get("/users/me/passkeys")).data as { name: string }[])[0].name).toBe("Test device");
    });

    it("can rename one", async () => {
      const user = await createUser("member");
      const client = await user.signIn();
      const { saved } = await addPasskey(user, client, "Old name");
      expect((await client.patch(`/users/me/passkeys/${saved.passkey.id}`, { name: "Work phone" })).status).toBe(200);
      expect(((await client.get("/users/me/passkeys")).data as { name: string }[])[0].name).toBe("Work phone");
      expect((await client.patch(`/users/me/passkeys/${saved.passkey.id}`, { name: "" })).status).toBe(400);
    });
  });

  describe("with the workspace requirement and administrators", () => {
    afterAll(async () => {
      await db().query(`UPDATE workspaces SET settings = settings - 'twoFactorRequired'`);
    });

    it("counts as the required second factor — and cannot be removed while it is the only one", async () => {
      const adminUser = await createUser("admin");
      const admin = await adminUser.signIn();
      await addPasskey(adminUser, admin);
      const member = await createUser("member");
      const client = await member.signIn();
      const { saved } = await addPasskey(member, client);

      try {
        expect((await admin.patch("/admin/settings", { twoFactorRequired: true })).status).toBe(204); // a passkey is enough to require it
        const login = await password(member);
        expect(login.data.code).toBe("two_factor_required"); // not "setup required": a passkey counts

        const refused = await request("DELETE", `/api/v1/users/me/passkeys/${saved.passkey.id}`, { body: { password: member.password }, cookie: client.cookie, ip: client.ip });
        expect(refused.status).toBe(403);
        expect(refused.data.code).toBe("required_by_workspace");
      } finally {
        await admin.patch("/admin/settings", { twoFactorRequired: false });
      }
    });

    it("is removed by an administrator's two-factor reset, which ends their sessions", async () => {
      const boss = await owner();
      const user = await createUser("member");
      const session = await user.signIn();
      await addPasskey(user, session);
      const listed = ((await boss.get("/admin/users")).data as { id: string; twoFactorEnabled: boolean }[]).find((row) => row.id === user.id);
      expect(listed?.twoFactorEnabled).toBe(true); // a passkey alone shows as "on"

      expect((await boss.delete(`/admin/users/${user.id}/two-factor`)).status).toBe(204);
      expect((await session.get("/auth/me")).status).toBe(401);
      expect((await db().query(`SELECT 1 FROM user_passkeys WHERE user_id = $1`, [user.id])).rowCount).toBe(0);
      expect((await password(user)).status).toBe(200);
    });
  });
});
