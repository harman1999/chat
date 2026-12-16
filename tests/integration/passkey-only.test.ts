import { beforeEach, describe, expect, it } from "vitest";
import { api, Client, clearPasswordLimits, clearSecurityCounters, createUser, db, owner, type TestUser } from "./helpers";
import { SoftwareAuthenticator } from "./software-authenticator";

/** Passkey-only accounts: the password is refused at sign-in. */

const login = (user: TestUser) => api("POST", "/auth/login", { body: { email: user.email, password: user.password }, ip: user.ip });

async function addPasskey(user: TestUser, client: Client, device = new SoftwareAuthenticator()) {
  const options = await client.post("/users/me/passkeys/options", { password: user.password });
  const saved = await client.post("/users/me/passkeys", { name: "Mine", response: device.register(options.data) });
  expect(saved.status).toBe(201);
  return { device, id: saved.data.passkey.id as string };
}
async function signInWithPasskey(user: TestUser, device: SoftwareAuthenticator) {
  const begin = await api("POST", "/auth/passkey/options", { ip: user.ip });
  expect(begin.status, JSON.stringify(begin.data)).toBe(200);
  return api("POST", "/auth/passkey/verify", { body: { token: begin.data.token, response: device.sign(begin.data.options) }, ip: user.ip });
}
// The route shares the password-change rate limit, which the test would otherwise exhaust.
const setOnly = async (admin: Client, id: string, enabled: boolean) => {
  await clearPasswordLimits();
  return admin.put(`/admin/users/${id}/passkey-only`, { enabled });
};

beforeEach(clearSecurityCounters);

describe("passkey-only accounts", () => {
  it("needs a passkey first, then refuses the password at sign-in while the passkey still works", async () => {
    const admin = await owner();
    const user = await createUser("member");
    const client = await user.signIn();
    expect((await setOnly(admin, user.id, true)).status).toBe(409); // nothing to sign in with yet
    const { device } = await addPasskey(user, client);

    // With the password, a passkey is asked for as a second step; the password itself is accepted.
    const before = await login(user);
    expect(before.status).toBe(403);
    expect(JSON.stringify(before.data)).toContain("two_factor");
    expect((await setOnly(admin, user.id, true)).status).toBe(204);

    const refused = await login(user);
    expect(refused.status).toBe(401);
    expect(refused.data.error?.code ?? refused.data.code).toBe("invalid_credentials");
    // Sessions opened with the password are over.
    expect((await client.get("/auth/me")).status).toBe(401);
    const viaPasskey = await signInWithPasskey(user, device);
    expect(viaPasskey.status, JSON.stringify(viaPasskey.data)).toBe(200);

    // Switched off, the password works again.
    expect((await setOnly(admin, user.id, false)).status).toBe(204);
    expect((await login(user)).status).toBe(403);
  });

  it("answers a passkey-only account's password exactly as it answers a wrong one", async () => {
    const admin = await owner();
    const user = await createUser("member");
    await addPasskey(user, await user.signIn());
    await setOnly(admin, user.id, true);
    const right = await login(user);
    const wrong = await api("POST", "/auth/login", { body: { email: user.email, password: "not-the-password-0" }, ip: user.ip });
    expect(right.status).toBe(wrong.status);
    expect(right.data).toEqual(wrong.data);
  });

  it("will not let the last passkey be removed, and clears itself if an admin wipes their sign-in factors", async () => {
    const admin = await owner();
    const user = await createUser("member");
    const first = await addPasskey(user, await user.signIn());
    await setOnly(admin, user.id, true);
    const back = await signInWithPasskey(user, first.device);
    expect(back.status).toBe(200);
    const client = new Client(back.cookie, user.id, user.ip);

    const last = await client.call("DELETE", `/users/me/passkeys/${first.id}`, { password: user.password });
    expect(last.status).toBe(403);
    expect(last.data.error?.code ?? last.data.code).toBe("passkey_only");
    // With a second one added, the first can go.
    await addPasskey(user, client);
    expect((await client.call("DELETE", `/users/me/passkeys/${first.id}`, { password: user.password })).status).toBe(204);

    // An administrator wiping every factor puts the account back on its password.
    await clearPasswordLimits();
    expect((await admin.delete(`/admin/users/${user.id}/two-factor`)).status).toBe(204);
    expect((await login(user)).status).toBe(200);
    expect((await db().query(`SELECT passkey_only FROM users WHERE id = $1`, [user.id])).rows[0].passkey_only).toBe(false);
  });

  it("is listed on the user, and is audited", async () => {
    const admin = await owner();
    const user = await createUser("member");
    await addPasskey(user, await user.signIn());
    await setOnly(admin, user.id, true);
    const listed = (await admin.get("/admin/users")).data as { id: string; passkeyOnly: boolean }[];
    expect(listed.find((u) => u.id === user.id)?.passkeyOnly).toBe(true);
    const actions = (await db().query(`SELECT action FROM audit_log WHERE target LIKE $1`, [`${user.id}%`])).rows.map((r) => r.action);
    expect(actions).toContain("user.passkey_only_on");
  });

  it("is refused for the Owner, a person without the permission, and a rank they do not outrank", async () => {
    const admin = await owner();
    const member = await (await createUser("member")).signIn();
    const other = await createUser("member");
    await addPasskey(other, await other.signIn());
    expect((await setOnly(member, other.id, true)).status).toBe(403);
    const me = admin.userId;
    const ownerTry = await setOnly(admin, me, true);
    expect(ownerTry.status).toBe(409);
    expect(ownerTry.data.error?.code ?? ownerTry.data.code).toBe("owner_keeps_password");
    expect((await setOnly(admin, "u_nobody", true)).status).toBe(404);
  });
});
