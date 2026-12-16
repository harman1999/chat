import { beforeAll, describe, expect, it } from "vitest";
import { api, clearSecurityCounters, createUser, db, lockAccount, mailAvailable, mailbox, newIp } from "./helpers";

const up = await mailAvailable();
const tokenFrom = (text: string) => /reset-password\?token=([A-Za-z0-9_-]+)/.exec(text)?.[1] ?? "";

async function requestReset(email: string): Promise<string> {
  await mailbox.clear();
  const reply = await api("POST", "/auth/forgot-password", { body: { email }, ip: newIp() });
  expect(reply.status).toBe(202);
  const mails = await mailbox.all();
  const mail = mails.find((candidate) => candidate.to.includes(email) && /reset/i.test(candidate.subject));
  expect(mail).toBeTruthy();
  return tokenFrom(await mailbox.text(mail!.id));
}

describe.skipIf(!up)("password reset by email", () => {
  beforeAll(clearSecurityCounters);

  it("emails a link, sets the new password once, ends every session and notifies the person", async () => {
    const user = await createUser("member");
    const session = await user.signIn();
    const token = await requestReset(user.email);
    expect(token).toMatch(/^hlx_reset_[A-Za-z0-9_-]{43}$/); // 256 random bits, recognisable if leaked

    const newPassword = "my-brand-new-password-1";
    await mailbox.clear();
    expect((await api("POST", "/auth/reset-password", { body: { token, newPassword }, ip: newIp() })).status).toBe(204);
    expect(mailbox.has(await mailbox.all(), "password was changed", user.email)).toBe(true);

    expect((await session.get("/auth/me")).status).toBe(401);
    expect((await api("POST", "/auth/login", { body: { email: user.email, password: user.password }, ip: user.ip })).status).toBe(401);
    expect((await api("POST", "/auth/login", { body: { email: user.email, password: newPassword }, ip: user.ip })).status).toBe(200);
  });

  it("refuses a weak password without spending the link, so a better one can still be set", async () => {
    const user = await createUser("member");
    const token = await requestReset(user.email);
    const weak = await api("POST", "/auth/reset-password", { body: { token, newPassword: "Password123456!" }, ip: newIp() });
    expect(weak.status).toBe(422);
    expect(weak.data.code).toBe("weak_password");
    expect((await api("POST", "/auth/login", { body: { email: user.email, password: user.password }, ip: user.ip })).status).toBe(200); // nothing changed
    expect((await api("POST", "/auth/reset-password", { body: { token, newPassword: "a-better-phrase-for-reset-7" }, ip: newIp() })).status).toBe(204);
  });

  it("works only once", async () => {
    const user = await createUser("member");
    const token = await requestReset(user.email);
    expect((await api("POST", "/auth/reset-password", { body: { token, newPassword: "first-new-password-1" }, ip: newIp() })).status).toBe(204);
    const again = await api("POST", "/auth/reset-password", { body: { token, newPassword: "second-new-password-2" }, ip: newIp() });
    expect(again.status).toBe(400);
    expect(again.data.code).toBe("invalid_token");
  });

  it("does not work after the newest link replaces it, or once it has expired", async () => {
    const user = await createUser("member");
    const first = await requestReset(user.email);
    const second = await requestReset(user.email);
    expect((await api("POST", "/auth/reset-password", { body: { token: first, newPassword: "replaced-link-password-1" }, ip: newIp() })).status).toBe(400);

    await db().query(`UPDATE password_reset_tokens SET expires_at = now() - interval '1 minute' WHERE user_id = $1`, [user.id]);
    expect((await api("POST", "/auth/reset-password", { body: { token: second, newPassword: "expired-link-password-1" }, ip: newIp() })).status).toBe(400);
  });

  it("stores only a hash of the token", async () => {
    const user = await createUser("member");
    const token = await requestReset(user.email);
    expect((await db().query(`SELECT 1 FROM password_reset_tokens WHERE token_hash = $1`, [token])).rowCount).toBe(0);
    expect((await db().query(`SELECT 1 FROM password_reset_tokens WHERE user_id = $1`, [user.id])).rowCount).toBe(1);
  });

  it("refuses a made-up or malformed token, and a weak new password", async () => {
    for (const token of ["nonsense", "", "a".repeat(43)]) {
      const reply = await api("POST", "/auth/reset-password", { body: { token, newPassword: "long-enough-password-1" }, ip: newIp() });
      expect(reply.status, token).toBeGreaterThanOrEqual(400);
      expect(reply.status).toBeLessThan(500);
    }
    const user = await createUser("member");
    const token = await requestReset(user.email);
    expect((await api("POST", "/auth/reset-password", { body: { token, newPassword: "short" }, ip: newIp() })).status).toBe(400);
  });

  it("answers the same for an address with no account — and sends nothing", async () => {
    const real = await createUser("member");
    await mailbox.clear();
    const known = await api("POST", "/auth/forgot-password", { body: { email: real.email }, ip: newIp() });
    const ghost = await api("POST", "/auth/forgot-password", { body: { email: "no-such-person@test.helix.invalid" }, ip: newIp() });
    expect(known.status).toBe(202);
    expect(ghost.status).toBe(202);
    expect(ghost.data).toEqual(known.data);
    const mails = await mailbox.all();
    expect(mails.some((mail) => mail.to.includes("no-such-person@test.helix.invalid"))).toBe(false);
  });

  it("lifts an account lockout — the way back in when someone has been guessing", async () => {
    const user = await createUser("member");
    await lockAccount(user.email);
    expect((await api("POST", "/auth/login", { body: { email: user.email, password: user.password }, ip: newIp() })).status).toBe(429);
    const token = await requestReset(user.email); // still possible while locked
    await api("POST", "/auth/reset-password", { body: { token, newPassword: "unlocked-by-reset-1" }, ip: newIp() });
    expect((await api("POST", "/auth/login", { body: { email: user.email, password: "unlocked-by-reset-1" }, ip: newIp() })).status).toBe(200);
  });

  it("limits how many emails one address is sent — silently, so the limit reveals nothing either", async () => {
    const user = await createUser("member");
    await mailbox.clear();
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) statuses.push((await api("POST", "/auth/forgot-password", { body: { email: user.email }, ip: newIp() })).status);
    expect(new Set(statuses)).toEqual(new Set([202])); // always the same answer
    const sent = (await mailbox.all(2500)).filter((mail) => mail.to.includes(user.email));
    expect(sent.length).toBeGreaterThanOrEqual(1);
    expect(sent.length).toBeLessThanOrEqual(3); // …but only three actually go out
  });
});
