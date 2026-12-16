import { createHash } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { api, createUser, db, newIp, owner, request, signIn, type TestUser } from "./helpers";

const tokenOf = (cookie: string) => cookie.split("=").slice(1).join("=");
const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

describe("sign-in and sessions", () => {
  let user: TestUser;
  beforeAll(async () => {
    user = await createUser("member");
  });

  it("signs in, returns the person and never the token", async () => {
    const reply = await api("POST", "/auth/login", { body: { email: user.email, password: user.password }, ip: user.ip });
    expect(reply.status).toBe(200);
    expect(reply.data.user.email).toBe(user.email);
    expect(reply.cookie).toMatch(/^helix_session=./);
    const token = tokenOf(reply.cookie);
    expect(JSON.stringify(reply.data)).not.toContain(token);
  });

  it("hardens the cookie: HttpOnly, SameSite=Lax, Secure in production, path /", async () => {
    const reply = await api("POST", "/auth/login", { body: { email: user.email, password: user.password }, ip: user.ip });
    expect(reply.setCookie).toMatch(/HttpOnly/i);
    expect(reply.setCookie).toMatch(/SameSite=lax/i);
    expect(reply.setCookie).toMatch(/Path=\//i);
    expect(reply.setCookie).toMatch(/Secure/i);
  });

  it("stores only a SHA-256 of the token — a copy of the database holds nothing replayable", async () => {
    const reply = await api("POST", "/auth/login", { body: { email: user.email, password: user.password }, ip: user.ip });
    const token = tokenOf(reply.cookie);
    expect(Buffer.from(token, "base64url")).toHaveLength(32);
    const byHash = await db().query(`SELECT user_id FROM sessions WHERE id = $1`, [sha256(token)]);
    expect(byHash.rows).toHaveLength(1);
    const byToken = await db().query(`SELECT 1 FROM sessions WHERE id = $1`, [token]);
    expect(byToken.rows).toHaveLength(0);
  });

  it("never shows the token in the list of active sessions", async () => {
    const client = await user.signIn();
    const listed = await client.get("/users/me/sessions");
    expect(listed.status).toBe(200);
    expect(JSON.stringify(listed.data)).not.toContain(tokenOf(client.cookie));
  });

  it("answers a wrong password and an unknown address in exactly the same way", async () => {
    const wrong = await api("POST", "/auth/login", { body: { email: user.email, password: "not-the-password-1" }, ip: newIp() });
    const unknown = await api("POST", "/auth/login", { body: { email: "nobody-at-all@test.helix.invalid", password: "not-the-password-1" }, ip: newIp() });
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(wrong.data).toEqual(unknown.data);
    expect(wrong.cookie).toBe("");
  });

  it("refuses malformed sign-in bodies without a 500", async () => {
    for (const body of [{}, { email: "not an email", password: "x" }, { email: "a@", password: "x" }, { email: user.email }, { email: user.email, password: "" }, { email: user.email, password: "x".repeat(600) }]) {
      const reply = await api("POST", "/auth/login", { body, ip: newIp() });
      expect(reply.status).toBe(400);
    }
    const garbage = await api("POST", "/auth/login", { raw: "{not json", headers: { "content-type": "application/json" }, ip: newIp() });
    expect(garbage.status).toBe(400);
  });

  it("ends a session on sign-out — the old cookie stops working", async () => {
    const client = await user.signIn();
    expect((await client.get("/auth/me")).status).toBe(200);
    expect((await client.post("/auth/logout")).status).toBe(204);
    expect((await client.get("/auth/me")).status).toBe(401);
    expect(await db().query(`SELECT 1 FROM sessions WHERE id = $1`, [sha256(tokenOf(client.cookie))])).toMatchObject({ rowCount: 0 });
  });

  it("rejects made-up, empty and oversized session cookies", async () => {
    for (const cookie of ["helix_session=not-a-real-token", "helix_session=", `helix_session=${"a".repeat(500)}`, "helix_session=" + Buffer.alloc(32).toString("base64url")]) {
      expect((await api("GET", "/auth/me", { cookie })).status).toBe(401);
    }
  });

  describe("keep me signed in", () => {
    it("is on by default: a persistent cookie lasting as long as the workspace allows", async () => {
      const reply = await api("POST", "/auth/login", { body: { email: user.email, password: user.password }, ip: user.ip });
      expect(reply.setCookie).toMatch(/Max-Age=\d+|Expires=/i);
      const row = await db().query(`SELECT extract(epoch FROM expires_at - now())/3600 AS hours FROM sessions WHERE id = $1`, [sha256(tokenOf(reply.cookie))]);
      expect(Number(row.rows[0].hours)).toBeGreaterThan(24);
    });

    it("when off: a session cookie that goes with the browser, and the server ends it within 12 hours", async () => {
      const reply = await api("POST", "/auth/login", { body: { email: user.email, password: user.password, remember: false }, ip: user.ip });
      expect(reply.status).toBe(200);
      expect(reply.setCookie).not.toMatch(/Max-Age|Expires/i);
      const row = await db().query(`SELECT extract(epoch FROM expires_at - now())/3600 AS hours FROM sessions WHERE id = $1`, [sha256(tokenOf(reply.cookie))]);
      expect(Number(row.rows[0].hours)).toBeLessThanOrEqual(12.01);
      expect(Number(row.rows[0].hours)).toBeGreaterThan(11);
    });

    it("takes only a real boolean", async () => {
      expect((await api("POST", "/auth/login", { body: { email: user.email, password: user.password, remember: "yes" }, ip: user.ip })).status).toBe(400);
    });
  });

  describe("changing the password", () => {
    it("ends the person's other sessions, keeps this one, and retires the old password", async () => {
      const mine = await createUser("member");
      const here = await mine.signIn();
      const elsewhere = await mine.signIn();
      const newPassword = "a-brand-new-password-9";

      const change = await here.put("/users/me/password", { currentPassword: mine.password, newPassword });
      expect(change.status).toBe(204);

      expect((await here.get("/auth/me")).status).toBe(200);
      expect((await elsewhere.get("/auth/me")).status).toBe(401);
      expect((await api("POST", "/auth/login", { body: { email: mine.email, password: mine.password }, ip: newIp() })).status).toBe(401);
      expect((await api("POST", "/auth/login", { body: { email: mine.email, password: newPassword }, ip: newIp() })).status).toBe(200);
    });

    it("needs the current password, and the new one must be 12+ characters", async () => {
      const mine = await createUser("member");
      const client = await mine.signIn();
      expect((await client.put("/users/me/password", { currentPassword: "wrong-current-pw", newPassword: "another-long-password" })).status).toBe(403);
      expect((await client.put("/users/me/password", { currentPassword: mine.password, newPassword: "short" })).status).toBe(400);
    });
  });

  describe("deactivation", () => {
    it("signs the person out at once and keeps them out until reactivated", async () => {
      const boss = await owner();
      const target = await createUser("member");
      const session = await target.signIn();
      expect((await session.get("/auth/me")).status).toBe(200);

      expect((await boss.put(`/admin/users/${target.id}/status`, { status: "deactivated" })).status).toBe(204);
      expect((await session.get("/auth/me")).status).toBe(401);
      const refused = await api("POST", "/auth/login", { body: { email: target.email, password: target.password }, ip: target.ip });
      expect(refused.status).toBe(403);
      expect(refused.data.code).toBe("account_deactivated");

      expect((await boss.put(`/admin/users/${target.id}/status`, { status: "active" })).status).toBe(204);
      expect((await signIn(target.email, target.password, {}, target.ip)).userId).toBe(target.id);
    });

    it("refuses a session cookie of a deactivated account even when nothing ended the session (a path that forgot to)", async () => {
      const target = await createUser("member");
      const session = await target.signIn();
      expect((await session.get("/auth/me")).status).toBe(200);
      await db().query(`UPDATE users SET account_status = 'deactivated' WHERE id = $1`, [target.id]);
      expect((await db().query(`SELECT 1 FROM sessions WHERE user_id = $1`, [target.id])).rowCount).toBeGreaterThan(0);
      expect((await session.get("/auth/me")).status).toBe(401);
      await db().query(`UPDATE users SET account_status = 'active' WHERE id = $1`, [target.id]);
      expect((await session.get("/auth/me")).status).toBe(200);
    });
  });

  it("keeps working from the shared request helper (sanity)", async () => {
    expect((await request("GET", "/api/v1/auth/me")).status).toBe(401);
  });
});
