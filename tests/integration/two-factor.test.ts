import { afterAll, describe, expect, it } from "vitest";
import { base32Decode, hotp } from "@server/lib/totp";
import { api, clearSecurityCounters, createUser, db, owner, type Client, type TestUser } from "./helpers";

/** The six digits for an absolute 30-second step. */
const codeAt = (secret: string, step: number) => hotp(base32Decode(secret), step);
const nowStep = () => Math.floor(Date.now() / 1000 / 30);

/** Turns two-factor on for a person through Settings. Returns the secret, the step used, and the recovery codes. */
async function enrol(user: TestUser, client: Client) {
  const setup = await client.post("/users/me/two-factor/setup", { password: user.password });
  expect(setup.status).toBe(200);
  const step = nowStep();
  const enable = await client.post("/users/me/two-factor/enable", { code: codeAt(setup.data.secret, step) });
  expect(enable.status).toBe(200);
  return { secret: setup.data.secret as string, step, recovery: enable.data.recoveryCodes as string[] };
}
const login = (user: TestUser) => api("POST", "/auth/login", { body: { email: user.email, password: user.password }, ip: user.ip });

describe("two-factor sign-in", () => {
  afterAll(clearSecurityCounters);

  describe("turning it on", () => {
    it("asks for the password first, then proves the phone works before switching on", async () => {
      const user = await createUser("member");
      const client = await user.signIn();
      expect((await client.post("/users/me/two-factor/setup", { password: "wrong-password-xx" })).status).toBe(403);
      expect((await client.post("/users/me/two-factor/enable", { code: "123456" })).data.code).toBe("setup_not_started");

      const setup = await client.post("/users/me/two-factor/setup", { password: user.password });
      expect(setup.data.secret).toMatch(/^[A-Z2-7]{32}$/);
      expect(setup.data.qr).toMatch(/^data:image\/png;base64,/);
      expect(setup.data.otpauthUrl).toMatch(/^otpauth:\/\/totp\//);
      expect((await client.get("/users/me/two-factor")).data.enabled).toBe(false); // not on until a code is proved

      expect((await client.post("/users/me/two-factor/enable", { code: "000000" })).data.code).toBe("invalid_code");
      const done = await client.post("/users/me/two-factor/enable", { code: codeAt(setup.data.secret, nowStep()) });
      expect(done.status).toBe(200);
      expect(done.data.recoveryCodes).toHaveLength(10);
      expect(new Set(done.data.recoveryCodes).size).toBe(10);
      expect(await client.get("/users/me/two-factor")).toMatchObject({ data: { enabled: true, recoveryCodesLeft: 10 } });
    });

    it("stores the secret encrypted and the recovery codes only as hashes", async () => {
      const user = await createUser("member");
      const client = await user.signIn();
      const { secret, recovery } = await enrol(user, client);
      const row = await db().query(`SELECT secret_enc FROM user_totp WHERE user_id = $1`, [user.id]);
      expect(row.rows[0].secret_enc).toMatch(/^v2\./);
      expect(row.rows[0].secret_enc).not.toContain(secret);
      const hashes = (await db().query(`SELECT code_hash FROM user_recovery_codes WHERE user_id = $1`, [user.id])).rows.map((r) => r.code_hash);
      expect(hashes).toHaveLength(10);
      for (const code of recovery) expect(hashes).not.toContain(code);
      expect(JSON.stringify((await client.get("/users/me/two-factor")).data)).not.toContain(secret);
    });

    it("cannot be started twice over an existing setup", async () => {
      const user = await createUser("member");
      const client = await user.signIn();
      await enrol(user, client);
      expect((await client.post("/users/me/two-factor/setup", { password: user.password })).status).toBe(409);
    });
  });

  describe("signing in", () => {
    it("gives no session for a correct password alone", async () => {
      const user = await createUser("member");
      await enrol(user, await user.signIn());
      const reply = await login(user);
      expect(reply.status).toBe(403);
      expect(reply.data.code).toBe("two_factor_required");
      expect(reply.data.challenge).toEqual(expect.any(String));
      expect(reply.cookie).toBe("");
      expect(JSON.stringify(reply.data)).not.toMatch(/"user"/);
    });

    it("signs in with a right code, and never accepts the same code twice", async () => {
      const user = await createUser("member");
      const { secret, step } = await enrol(user, await user.signIn());

      const first = await login(user);
      // the code used to enrol is spent
      expect((await api("POST", "/auth/two-factor/verify", { body: { challenge: first.data.challenge, code: codeAt(secret, step) }, ip: user.ip })).status).toBe(401);
      const ok = await api("POST", "/auth/two-factor/verify", { body: { challenge: first.data.challenge, code: codeAt(secret, step + 1) }, ip: user.ip });
      expect(ok.status).toBe(200);
      expect(ok.cookie).toMatch(/^helix_session=./);
      expect((await api("GET", "/auth/me", { cookie: ok.cookie })).status).toBe(200);

      // …and that code is spent now, and the challenge is gone
      const again = await login(user);
      expect((await api("POST", "/auth/two-factor/verify", { body: { challenge: again.data.challenge, code: codeAt(secret, step + 1) }, ip: user.ip })).status).toBe(401);
      expect((await api("POST", "/auth/two-factor/verify", { body: { challenge: first.data.challenge, code: codeAt(secret, step + 1) }, ip: user.ip })).data.code).toBe("challenge_expired");
    });

    it("refuses a made-up challenge", async () => {
      const reply = await api("POST", "/auth/two-factor/verify", { body: { challenge: "not-a-challenge", code: "123456" } });
      expect(reply.status).toBe(401);
      expect(reply.data.code).toBe("challenge_expired");
    });

    it("ends the challenge after five wrong codes, even for a right one", async () => {
      const user = await createUser("member");
      const { recovery } = await enrol(user, await user.signIn());
      const { data } = await login(user);
      for (let i = 0; i < 5; i++) {
        expect((await api("POST", "/auth/two-factor/verify", { body: { challenge: data.challenge, code: "111111" }, ip: user.ip })).data.code).toBe("invalid_code");
      }
      const late = await api("POST", "/auth/two-factor/verify", { body: { challenge: data.challenge, code: recovery[0] }, ip: user.ip });
      expect(late.status).toBe(401);
      expect(late.data.code).toBe("challenge_expired");
    });

    it("limits guessing per account across fresh challenges — ten wrong codes pause it", async () => {
      await clearSecurityCounters();
      const user = await createUser("member");
      const { recovery } = await enrol(user, await user.signIn());
      for (let round = 0; round < 2; round++) {
        const { data } = await login(user);
        for (let i = 0; i < 5; i++) await api("POST", "/auth/two-factor/verify", { body: { challenge: data.challenge, code: "111111" }, ip: user.ip });
      }
      const next = await login(user);
      const paused = await api("POST", "/auth/two-factor/verify", { body: { challenge: next.data.challenge, code: recovery[0] }, ip: user.ip });
      expect(paused.status).toBe(429);
      await clearSecurityCounters();
    });
  });

  describe("recovery codes", () => {
    it("work once each, forgive case and spacing, and count down", async () => {
      const user = await createUser("member");
      const { recovery } = await enrol(user, await user.signIn());
      const sloppy = recovery[0].toLowerCase().replace("-", " ");
      const first = await api("POST", "/auth/two-factor/verify", { body: { challenge: (await login(user)).data.challenge, code: sloppy }, ip: user.ip });
      expect(first.status).toBe(200);
      expect(first.data).toMatchObject({ usedRecoveryCode: true, recoveryCodesLeft: 9 });
      const reused = await api("POST", "/auth/two-factor/verify", { body: { challenge: (await login(user)).data.challenge, code: recovery[0] }, ip: user.ip });
      expect(reused.status).toBe(401);
    });

    it("are replaced by a new set that needs the password and a code — and the old set dies", async () => {
      const user = await createUser("member");
      const client = await user.signIn();
      const { recovery } = await enrol(user, client);
      expect((await client.post("/users/me/two-factor/recovery-codes", { password: "wrong-password-xx", code: recovery[1] })).status).toBe(403);
      expect((await client.post("/users/me/two-factor/recovery-codes", { password: user.password, code: "000000" })).status).toBe(403);
      const fresh = await client.post("/users/me/two-factor/recovery-codes", { password: user.password, code: recovery[1] });
      expect(fresh.status).toBe(200);
      expect(fresh.data.recoveryCodes).toHaveLength(10);
      const old = await api("POST", "/auth/two-factor/verify", { body: { challenge: (await login(user)).data.challenge, code: recovery[2] }, ip: user.ip });
      expect(old.status).toBe(401);
      const now = await api("POST", "/auth/two-factor/verify", { body: { challenge: (await login(user)).data.challenge, code: fresh.data.recoveryCodes[0] }, ip: user.ip });
      expect(now.status).toBe(200);
    });
  });

  describe("turning it off", () => {
    it("needs the password and a current code; afterwards the password alone works", async () => {
      const user = await createUser("member");
      const client = await user.signIn();
      const { recovery } = await enrol(user, client);
      expect((await client.post("/users/me/two-factor/disable", { password: "wrong-password-xx", code: recovery[0] })).status).toBe(403);
      expect((await client.post("/users/me/two-factor/disable", { password: user.password, code: "000000" })).status).toBe(403);
      expect((await client.post("/users/me/two-factor/disable", { password: user.password, code: recovery[0] })).status).toBe(204);
      expect((await login(user)).status).toBe(200);
      expect((await db().query(`SELECT 1 FROM user_recovery_codes WHERE user_id = $1`, [user.id])).rowCount).toBe(0);
    });
  });

  describe("an administrator resetting someone's", () => {
    it("turns it off, ends all their sessions, and works only on people below them", async () => {
      const boss = await owner();
      const user = await createUser("member");
      const session = await user.signIn();
      await enrol(user, session);
      expect((await session.get("/auth/me")).status).toBe(200);

      expect((await boss.delete(`/admin/users/${user.id}/two-factor`)).status).toBe(204);
      expect((await session.get("/auth/me")).status).toBe(401);
      expect((await login(user)).status).toBe(200); // password alone again
      expect((await boss.delete(`/admin/users/${user.id}/two-factor`)).status).toBe(409); // nothing left to reset
      expect(((await boss.get("/admin/users")).data as { id: string; twoFactorEnabled: boolean }[]).find((row) => row.id === user.id)?.twoFactorEnabled).toBe(false);
    });

    it("cannot be used on yourself, by a member, or by an administrator on a peer", async () => {
      const boss = await owner();
      const ownerRow = ((await boss.get("/admin/users")).data as { id: string; email: string }[]).find((row) => row.email === "owner@test.helix.invalid")!;
      expect((await boss.delete(`/admin/users/${ownerRow.id}/two-factor`)).status).toBe(400);
      const member = await (await createUser("member")).signIn();
      const peerA = await createUser("admin");
      const peerB = await createUser("admin");
      expect((await member.delete(`/admin/users/${peerA.id}/two-factor`)).status).toBe(403);
      expect((await (await peerA.signIn()).delete(`/admin/users/${peerB.id}/two-factor`)).status).toBe(403);
    });
  });

  describe("when the workspace requires it", () => {
    const setRequired = async (admin: Client, value: boolean) => admin.patch("/admin/settings", { twoFactorRequired: value });
    afterAll(async () => {
      await db().query(`UPDATE workspaces SET settings = settings - 'twoFactorRequired'`);
    });

    it("cannot be required by someone who has not set it up themselves — they would lock themselves out", async () => {
      const admin = await (await createUser("admin")).signIn();
      const reply = await setRequired(admin, true);
      expect(reply.status).toBe(409);
      expect(reply.data.code).toBe("enrol_first");
    });

    it("walks a person without it through setup before they get any session — and then cannot be turned off", async () => {
      const adminUser = await createUser("admin");
      const admin = await adminUser.signIn();
      await enrol(adminUser, admin);
      const member = await createUser("member");

      try {
        expect((await setRequired(admin, true)).status).toBe(204);

        const first = await login(member);
        expect(first.status).toBe(403);
        expect(first.data.code).toBe("two_factor_setup_required");
        expect(first.cookie).toBe("");
        const challenge = first.data.challenge as string;

        // can't enrol before the secret has been shown, nor with a wrong code
        expect((await api("POST", "/auth/two-factor/enrol", { body: { challenge, code: "123456" }, ip: member.ip })).data.code).toBe("setup_not_started");
        const setup = await api("POST", "/auth/two-factor/setup", { body: { challenge }, ip: member.ip });
        expect(setup.status).toBe(200);
        expect((await api("POST", "/auth/two-factor/enrol", { body: { challenge, code: "000000" }, ip: member.ip })).status).toBe(401);

        const done = await api("POST", "/auth/two-factor/enrol", { body: { challenge, code: codeAt(setup.data.secret, nowStep()) }, ip: member.ip });
        expect(done.status).toBe(200);
        expect(done.data.recoveryCodes).toHaveLength(10);
        expect(done.cookie).toMatch(/^helix_session=./);

        const session = { get: (path: string) => api("GET", path, { cookie: done.cookie }) };
        expect((await session.get("/auth/me")).status).toBe(200);
        const status = (await session.get("/users/me/two-factor")).data;
        expect(status).toMatchObject({ enabled: true, required: true });
        const off = await api("POST", "/users/me/two-factor/disable", { body: { password: member.password, code: done.data.recoveryCodes[0] }, cookie: done.cookie, ip: member.ip });
        expect(off.status).toBe(403);
        expect(off.data.code).toBe("required_by_workspace");
      } finally {
        await setRequired(admin, false);
      }
    });

    it("does not let a sign-in challenge that was for a code be used to start a fresh setup", async () => {
      const user = await createUser("member");
      await enrol(user, await user.signIn());
      const { data } = await login(user); // a "verify" challenge
      expect((await api("POST", "/auth/two-factor/setup", { body: { challenge: data.challenge }, ip: user.ip })).status).toBe(401);
    });
  });
});
