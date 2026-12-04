import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { api, clearSecurityCounters, createUser, db, lockAccount, newIp, owner, signIn } from "./helpers";

const wrong = (email: string) => api("POST", "/auth/login", { body: { email, password: "definitely-wrong-password" }, ip: newIp() });

describe("account lockout", () => {
  beforeEach(clearSecurityCounters);
  afterAll(clearSecurityCounters);

  it("locks after exactly ten wrong passwords — and then refuses even the right one", async () => {
    const user = await createUser("member");
    for (let i = 1; i <= 9; i++) expect((await wrong(user.email)).status).toBe(401);
    // still allowed in: nine failures do not lock
    expect((await api("POST", "/auth/login", { body: { email: user.email, password: user.password }, ip: newIp() })).status).toBe(200);
  });

  it("counts a tenth failure, then answers 429 — right password or wrong", async () => {
    const user = await createUser("member");
    await lockAccount(user.email);
    const withRight = await api("POST", "/auth/login", { body: { email: user.email, password: user.password }, ip: newIp() });
    expect(withRight.status).toBe(429);
    expect(withRight.cookie).toBe("");
    expect((await wrong(user.email)).status).toBe(429);
    expect(withRight.headers.get("retry-after")).toMatch(/^\d+$/);
  });

  it("looks exactly the same for an address with no account — a lock reveals nothing", async () => {
    const real = await createUser("member");
    const ghost = "nobody-here@test.helix.invalid";
    await lockAccount(real.email);
    await lockAccount(ghost);
    const a = await api("POST", "/auth/login", { body: { email: real.email, password: "x-wrong-password" }, ip: newIp() });
    const b = await api("POST", "/auth/login", { body: { email: ghost, password: "x-wrong-password" }, ip: newIp() });
    expect(a.status).toBe(429);
    expect(b.status).toBe(429);
    expect(a.data).toEqual(b.data);
  });

  it("counts only failures: many successful sign-ins never lock anyone", async () => {
    const user = await createUser("member");
    for (let i = 0; i < 12; i++) await user.signIn();
    expect((await user.signIn()).userId).toBe(user.id);
  });

  it("forgets earlier failures after a successful sign-in", async () => {
    const user = await createUser("member");
    for (let i = 0; i < 6; i++) await wrong(user.email);
    await user.signIn();
    for (let i = 0; i < 9; i++) await wrong(user.email); // would be 15 in total without the reset
    expect((await user.signIn()).userId).toBe(user.id);
  });

  describe("unlocking by an administrator", () => {
    it("shows the account as locked, unlocks it at once, and records who did it", async () => {
      const boss = await owner();
      const user = await createUser("member");
      await lockAccount(user.email);

      const listed = (await boss.get("/admin/users")).data as { id: string; locked: boolean }[];
      expect(listed.find((row) => row.id === user.id)?.locked).toBe(true);
      expect(listed.filter((row) => row.id !== user.id && row.locked).length).toBe(0);

      expect((await boss.post(`/admin/users/${user.id}/unlock`)).status).toBe(204);
      expect((await user.signIn()).userId).toBe(user.id);
      expect(((await boss.get("/admin/users")).data as { id: string; locked: boolean }[]).find((row) => row.id === user.id)?.locked).toBe(false);

      const audit = await db().query(`SELECT 1 FROM audit_log WHERE action = 'user.unlocked' AND target LIKE $1`, [`${user.email}%`]);
      expect(audit.rowCount).toBe(1);
    });

    it("says so when the account is not locked", async () => {
      const boss = await owner();
      const user = await createUser("member");
      const reply = await boss.post(`/admin/users/${user.id}/unlock`);
      expect(reply.status).toBe(409);
      expect(reply.data.code).toBe("not_locked");
    });

    it("is refused for someone without the permission", async () => {
      const member = await createUser("member");
      const other = await createUser("member");
      await lockAccount(other.email);
      expect((await (await member.signIn()).post(`/admin/users/${other.id}/unlock`)).status).toBe(403);
    });

    it("is only for people below the caller — an administrator cannot unlock another, or the owner", async () => {
      const boss = await owner();
      const admin = await (await createUser("admin")).signIn();
      const peer = await createUser("admin");
      await lockAccount(peer.email);
      expect((await admin.post(`/admin/users/${peer.id}/unlock`)).status).toBe(403);

      const ownerRow = ((await boss.get("/admin/users")).data as { id: string; email: string }[]).find((row) => row.email === "owner@test.helix.invalid")!;
      await lockAccount("owner@test.helix.invalid");
      try {
        const reply = await admin.post(`/admin/users/${ownerRow.id}/unlock`);
        expect(reply.status).toBe(403);
        expect(reply.data.message).toMatch(/below your own level/);
      } finally {
        await clearSecurityCounters(); // the owner must be able to sign in again for the other files
      }
    });
  });

  describe("the alerts shown to administrators", () => {
    it("list who is locked out right now and count recent lockouts — and nothing once they are unlocked", async () => {
      const boss = await owner();
      const user = await createUser("member");
      const before = (await boss.get("/admin/security/alerts")).data;
      await lockAccount(user.email);

      const during = (await boss.get("/admin/security/alerts")).data;
      expect(during.lockedNow.map((row: { id: string }) => row.id)).toContain(user.id);
      expect(during.lockedNowTotal).toBe(before.lockedNowTotal + 1);
      expect(during.last24h.passwordLockouts).toBe(before.last24h.passwordLockouts + 1);
      expect(JSON.stringify(during)).not.toMatch(/password_hash|token/i);

      await boss.post(`/admin/users/${user.id}/unlock`);
      const after = (await boss.get("/admin/security/alerts")).data;
      expect(after.lockedNow.map((row: { id: string }) => row.id)).not.toContain(user.id);
      expect(after.lockedNowTotal).toBe(before.lockedNowTotal);
    });

    it("are for people who can manage authentication — not members", async () => {
      const member = await (await createUser("member")).signIn();
      expect((await member.get("/admin/security/alerts")).status).toBe(403);
      const admin = await (await createUser("admin")).signIn();
      expect((await admin.get("/admin/security/alerts")).status).toBe(200);
    });
  });

  it("is lifted by an administrator's password reset", async () => {
    const boss = await owner();
    const user = await createUser("member");
    await lockAccount(user.email);
    const reset = await boss.post(`/admin/users/${user.id}/password`);
    expect(reset.status).toBe(200);
    expect((await signIn(user.email, reset.data.password, {}, user.ip)).userId).toBe(user.id);
  });
});
