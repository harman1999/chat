import { afterAll, describe, expect, it } from "vitest";
import { createUser, db, newIp, owner, unique } from "./helpers";

/**
 * An end date on an account (a guest, a contractor): who may set it, what is refused, that it is shown, and that it
 * is acted on. The job that switches the account off is tested in guest-invites.test.ts; here it is only seen to
 * run for an account created with a date.
 */
const inMinutes = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
const row = async (id: string) => (await db().query(`SELECT account_status, access_expires_at FROM users WHERE id = $1`, [id])).rows[0];
const listed = async (client: Awaited<ReturnType<typeof owner>>, id: string) =>
  ((await client.get("/admin/users")).data as { id: string; accessExpiresAt: string | null }[]).find((person) => person.id === id);

describe("setting, moving and removing an access end date", () => {
  const made: string[] = [];
  afterAll(async () => { await db().query(`DELETE FROM users WHERE email = ANY($1::text[])`, [made]); });

  it("an administrator sets it on a member; it is listed; moving and removing it work; each is recorded", async () => {
    const admin = await (await createUser("admin", "Ae Admin")).signIn();
    const member = await createUser("member", "Ae Member");
    const when = inMinutes(60 * 24 * 10);
    expect((await admin.put(`/admin/users/${member.id}/access-end`, { expiresAt: when })).status).toBe(204);
    expect(new Date((await row(member.id)).access_expires_at).toISOString()).toBe(when);
    expect((await listed(admin, member.id))?.accessExpiresAt).toBe(when);

    const later = inMinutes(60 * 24 * 40);
    expect((await admin.put(`/admin/users/${member.id}/access-end`, { expiresAt: later })).status).toBe(204);
    expect((await listed(admin, member.id))?.accessExpiresAt).toBe(later);

    expect((await admin.put(`/admin/users/${member.id}/access-end`, { expiresAt: null })).status).toBe(204);
    expect((await listed(admin, member.id))?.accessExpiresAt).toBeNull();
    expect((await row(member.id)).access_expires_at).toBeNull();

    const logged = await db().query(`SELECT target FROM audit_log WHERE action = 'user.access_end_set' AND target LIKE $1 ORDER BY created_at`, [`${member.email}%`]);
    expect(logged.rows.map((r) => r.target)).toEqual([expect.stringContaining("ends "), expect.stringContaining("ends "), expect.stringContaining("open-ended")]);
  });

  it("refuses a time that is not ahead, one over three years away, and nonsense", async () => {
    const admin = await (await createUser("admin", "Ae Strict")).signIn();
    const member = await createUser("member", "Ae Target");
    const put = (expiresAt: unknown) => admin.put(`/admin/users/${member.id}/access-end`, { expiresAt });
    expect((await put(inMinutes(-30))).status).toBe(422);
    expect((await put(inMinutes(0.2))).status).toBe(422);
    expect((await put(inMinutes(60 * 24 * 366 * 4))).status).toBe(422);
    expect((await put("tomorrow")).status).toBe(400);
    expect((await put(undefined)).status).toBe(400);
    expect((await row(member.id)).access_expires_at).toBeNull();
  });

  it("is not for yourself, an Owner, someone at your own level, or a person without the permission", async () => {
    const boss = await owner();
    const admin = await createUser("admin", "Ae Rank");
    const adminIn = await admin.signIn();
    const otherAdmin = await createUser("admin", "Ae Peer");
    const member = await createUser("member", "Ae Plain");
    const memberIn = await member.signIn();
    const target = await createUser("member", "Ae Victim");
    const when = inMinutes(500);

    expect((await adminIn.put(`/admin/users/${admin.id}/access-end`, { expiresAt: when })).status).toBe(403); // oneself
    expect((await adminIn.put(`/admin/users/${boss.userId}/access-end`, { expiresAt: when })).status).toBe(403); // the Owner
    expect((await boss.put(`/admin/users/${boss.userId}/access-end`, { expiresAt: when })).status).toBe(403); // even the Owner's own
    expect((await adminIn.put(`/admin/users/${otherAdmin.id}/access-end`, { expiresAt: when })).status).toBe(403); // a peer
    expect((await memberIn.put(`/admin/users/${target.id}/access-end`, { expiresAt: when })).status).toBe(403); // no permission
    expect((await row(otherAdmin.id)).access_expires_at).toBeNull();
    expect((await row(target.id)).access_expires_at).toBeNull();
    // the Owner may set it on an administrator
    expect((await boss.put(`/admin/users/${otherAdmin.id}/access-end`, { expiresAt: when })).status).toBe(204);
  });

  it("is set when an account is made, refused if the date is not ahead, and the account is switched off when it passes", async () => {
    const boss = await owner();
    const roles = (await boss.get("/admin/roles")).data as { id: string; kind: string | null }[];
    const guestRole = roles.find((role) => role.kind === "guest")!.id;
    const email = `${unique("ae-new")}@test.helix.invalid`;
    made.push(email);
    const body = { email, fullName: "Ae Newcomer", password: "tangerine-harbour-quietly-7", roleId: guestRole, channels: [] as string[] };
    await db().query(`UPDATE workspaces SET settings = jsonb_set(COALESCE(settings, '{}'::jsonb), '{allowGuestAccounts}', 'true'::jsonb)`);
    try {
      const past = await boss.post("/admin/users", { ...body, accessExpiresAt: inMinutes(-5) });
      expect(past.status).toBe(422);
      expect((await db().query(`SELECT 1 FROM users WHERE email = $1`, [email])).rowCount).toBe(0); // nothing half-made

      const when = inMinutes(60 * 24 * 7);
      const created = await boss.post("/admin/users", { ...body, accessExpiresAt: when });
      expect(created.status).toBe(201);
      expect(new Date((await row(created.data.id)).access_expires_at).toISOString()).toBe(when);

      // the date passes: the gateway's job switches the account off
      await db().query(`UPDATE users SET access_expires_at = now() - interval '1 minute' WHERE id = $1`, [created.data.id]);
      const end = Date.now() + 20_000;
      while ((await row(created.data.id)).account_status !== "deactivated" && Date.now() < end) await new Promise((resolve) => setTimeout(resolve, 500));
      expect((await row(created.data.id)).account_status).toBe("deactivated");
      const login = await (await import("./helpers")).api("POST", "/auth/login", { body: { email, password: body.password }, ip: newIp() });
      expect(login.status).toBe(403);
    } finally {
      await db().query(`UPDATE workspaces SET settings = jsonb_set(COALESCE(settings, '{}'::jsonb), '{allowGuestAccounts}', 'false'::jsonb)`);
    }
  });
});
