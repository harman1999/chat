import { beforeAll, describe, expect, it } from "vitest";
import { base32Decode, hotp } from "@server/lib/totp";
import { api, clearSecurityCounters, createUser, lockAccount, mailAvailable, mailbox, newIp, OWNER, owner, type TestUser } from "./helpers";

const CHROME_WIN = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36";
const FIREFOX_LINUX = "Mozilla/5.0 (X11; Linux x86_64; rv:121.0) Gecko/20100101 Firefox/121.0";
const codeAt = (secret: string, step: number) => hotp(base32Decode(secret), step);
const nowStep = () => Math.floor(Date.now() / 1000 / 30);

const signInAs = (user: TestUser, userAgent: string) =>
  api("POST", "/auth/login", { body: { email: user.email, password: user.password }, ip: user.ip, headers: { "user-agent": userAgent } });

const up = await mailAvailable();

describe.skipIf(!up)("security emails", () => {
  beforeAll(async () => {
    await clearSecurityCounters();
  });

  describe("sign-ins from a new device, with a place", () => {
    it("say roughly where an address is when it is in the location database, and nothing for one that is not or is private", async () => {
      const user = await createUser("member");
      const from = (ip: string, userAgent: string) => api("POST", "/auth/login", { body: { email: user.email, password: user.password }, ip, headers: { "user-agent": userAgent } });
      await mailbox.clear();
      await from("198.51.100.20", CHROME_WIN); // the first device is recorded quietly
      const textOf = async () => {
        for (let i = 0; i < 100; i += 1) {
          const mail = (await mailbox.all()).find((m) => m.subject.includes("New sign-in"));
          if (mail) return mailbox.text(mail.id);
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
        throw new Error("the sign-in email never arrived");
      };

      await from("203.0.113.40", FIREFOX_LINUX); // a known place
      const located = await textOf();
      expect(located).toContain("Address: 203.0.113.40");
      expect(located).toContain("Near: Mumbai, Maharashtra, India (approximate, from the address)");

      await mailbox.clear();
      await from("198.51.100.21", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/17.0 Safari/605.1.15"); // not in the database
      const unknown = await textOf();
      expect(unknown).toContain("Address: 198.51.100.21");
      expect(unknown).not.toContain("Near:");

      await mailbox.clear();
      await from("10.9.8.7", "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120.0 Safari/537.36 Edg/120.0"); // private: never looked up
      expect(await textOf()).not.toContain("Near:");
    });
  });

  describe("sign-ins from a new device", () => {
    it("record the first device quietly, ignore a repeat, and mention a new one with its details", async () => {
      const user = await createUser("member");
      await mailbox.clear();
      await signInAs(user, CHROME_WIN);
      expect(await mailbox.all()).toHaveLength(0); // the first device is recorded, not announced
      await signInAs(user, CHROME_WIN);
      expect(await mailbox.all()).toHaveLength(0);

      await signInAs(user, FIREFOX_LINUX);
      const mails = await mailbox.all();
      expect(mailbox.has(mails, "New sign-in", user.email)).toBe(true);
      const text = await mailbox.text(mails.find((mail) => mail.subject.includes("New sign-in"))!.id);
      expect(text).toContain("Firefox on Linux");
      expect(text).toMatch(/Time: .* UTC/);
      expect(text).toContain("/forgot-password");
      expect(text).not.toMatch(/verify|confirm your/i); // never a "click to verify" link
    });
  });

  describe("failed sign-ins", () => {
    it("email the owner of the account once when it locks — and nobody for an address that does not exist", async () => {
      await clearSecurityCounters();
      const user = await createUser("member");
      await mailbox.clear();
      await lockAccount(user.email);
      await lockAccount("nobody-at-all@test.helix.invalid");
      for (let i = 0; i < 3; i++) await api("POST", "/auth/login", { body: { email: user.email, password: "wrong-again-xxx" }, ip: newIp() });
      const mails = await mailbox.all();
      expect(mails.filter((mail) => mail.to.includes(user.email) && /locked/.test(mail.subject))).toHaveLength(1);
      expect(mails.some((mail) => mail.to.includes("nobody-at-all@test.helix.invalid"))).toBe(false);
    });
  });

  describe("two-factor events", () => {
    it("announce turning it on, a recovery code being used, new codes, wrong-code attacks, and turning it off", async () => {
      await clearSecurityCounters();
      const user = await createUser("member");
      const client = await user.signIn();
      await mailbox.clear();

      const setup = await client.post("/users/me/two-factor/setup", { password: user.password });
      const step = nowStep();
      const enable = await client.post("/users/me/two-factor/enable", { code: codeAt(setup.data.secret, step) });
      const recovery: string[] = enable.data.recoveryCodes;
      expect(mailbox.has(await mailbox.all(), "Two-factor sign-in was turned on", user.email)).toBe(true);

      await mailbox.clear();
      const challenge = (await api("POST", "/auth/login", { body: { email: user.email, password: user.password }, ip: user.ip })).data.challenge;
      await api("POST", "/auth/two-factor/verify", { body: { challenge, code: recovery[0] }, ip: user.ip });
      const mails = await mailbox.all();
      expect(mailbox.has(mails, "recovery code was used", user.email)).toBe(true);
      expect(await mailbox.text(mails.find((mail) => mail.subject.includes("recovery code"))!.id)).toMatch(/9 codes are left/);

      await mailbox.clear();
      const regenerated = await client.post("/users/me/two-factor/recovery-codes", { password: user.password, code: recovery[1] });
      expect(mailbox.has(await mailbox.all(), "New recovery codes", user.email)).toBe(true);
      const fresh: string[] = regenerated.data.recoveryCodes; // the old set stopped working

      await mailbox.clear();
      for (let round = 0; round < 2; round++) {
        const { data } = await api("POST", "/auth/login", { body: { email: user.email, password: user.password }, ip: user.ip });
        for (let i = 0; i < 5; i++) await api("POST", "/auth/two-factor/verify", { body: { challenge: data.challenge, code: "111111" }, ip: user.ip });
      }
      expect(mailbox.has(await mailbox.all(), "Someone knows your", user.email)).toBe(true);

      await clearSecurityCounters();
      await mailbox.clear();
      await client.post("/users/me/two-factor/disable", { password: user.password, code: fresh[0] });
      expect(mailbox.has(await mailbox.all(), "Two-factor sign-in was turned off", user.email)).toBe(true);
    });
  });

  describe("account changes", () => {
    it("announce a password change, an email change (to the OLD address) and an administrator's reset (without the temporary password)", async () => {
      const boss = await owner();
      const user = await createUser("member");
      const client = await user.signIn();

      await mailbox.clear();
      await client.put("/users/me/password", { currentPassword: user.password, newPassword: "a-new-password-for-test-1" });
      expect(mailbox.has(await mailbox.all(), "password was changed", user.email)).toBe(true);

      await mailbox.clear();
      const fresh = `moved-${Date.now()}@test.helix.invalid`;
      const changed = await client.put("/users/me/email", { email: fresh, password: "a-new-password-for-test-1" });
      expect(changed.status).toBe(200);
      const mails = await mailbox.all();
      expect(mailbox.has(mails, "email address on your", user.email)).toBe(true); // the old one is warned
      expect(mailbox.has(mails, "email address on your", fresh)).toBe(false);

      await mailbox.clear();
      const reset = await boss.post(`/admin/users/${user.id}/password`);
      const resetMails = await mailbox.all();
      expect(mailbox.has(resetMails, "administrator reset your", fresh)).toBe(true);
      expect(await mailbox.text(resetMails.find((mail) => mail.subject.includes("administrator reset"))!.id)).not.toContain(reset.data.password);
    });
  });

  // Each of these locks accounts on purpose (ten failed password hashes apiece) and waits for mail: 25-30 s alone, so the default 30 s was luck.
  describe("alerts to administrators", { timeout: 90_000 }, () => {
    const admins = [OWNER.email];

    it("are NOT sent for one lockout (usually a typo)", async () => {
      await clearSecurityCounters();
      const user = await createUser("member");
      await mailbox.clear();
      await lockAccount(user.email);
      const mails = await mailbox.all();
      expect(mails.some((mail) => admins.some((admin) => mail.to.includes(admin)))).toBe(false);
    });

    it("go to the owner and administrators when the same account is locked three times in a day — once only", async () => {
      await clearSecurityCounters();
      const boss = await owner();
      const admin = await createUser("admin");
      const user = await createUser("member");
      await mailbox.clear();
      for (let i = 0; i < 2; i++) {
        await lockAccount(user.email);
        await boss.post(`/admin/users/${user.id}/unlock`);
      }
      expect(mailbox.has(await mailbox.all(), "keeps being locked")).toBe(false);

      await lockAccount(user.email);
      let mails = await mailbox.all();
      expect(mailbox.has(mails, "keeps being locked", OWNER.email)).toBe(true);
      expect(mailbox.has(mails, "keeps being locked", admin.email)).toBe(true);
      const text = await mailbox.text(mails.find((mail) => mail.subject.includes("keeps being locked"))!.id);
      expect(text).toContain(user.email);
      expect(text).toMatch(/3 times/);
      expect(text).toContain("/admin/audit-log");

      await boss.post(`/admin/users/${user.id}/unlock`);
      await mailbox.clear();
      await lockAccount(user.email);
      mails = await mailbox.all();
      expect(mailbox.has(mails, "keeps being locked")).toBe(false); // already told today
    });

    it("go out when three different accounts lock within an hour", async () => {
      await clearSecurityCounters();
      const people = [await createUser("member"), await createUser("member"), await createUser("member")];
      await mailbox.clear();
      await lockAccount(people[0].email);
      await lockAccount(people[1].email);
      expect(mailbox.has(await mailbox.all(), "locked in the last hour")).toBe(false);
      await lockAccount(people[2].email);
      const mails = await mailbox.all();
      expect(mailbox.has(mails, "locked in the last hour", OWNER.email)).toBe(true);
      const text = await mailbox.text(mails.find((mail) => mail.subject.includes("locked in the last hour"))!.id);
      for (const person of people) expect(text).toContain(person.email);
    });
  });
});
