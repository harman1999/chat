import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { api, createUser, db, newIp, owner, signIn, unique, type Client } from "./helpers";

/**
 * Guest invite links: a link that makes a guest, in named public channels only, whose access ends by
 * itself some days after they join. The things that must hold: the role is the server's choice (never the
 * request's), a guest link cannot reach a private channel, the end date counts from joining, and when it
 * passes the account stops working (existing sessions included) and stays stopped.
 */

const PASSWORD = "tangerine-harbour-quietly-7";
const joinedEmails: string[] = [];

async function setGuestsAllowed(on: boolean) {
  await db().query(`UPDATE workspaces SET settings = jsonb_set(COALESCE(settings, '{}'::jsonb), '{allowGuestAccounts}', $1::jsonb)`, [JSON.stringify(on)]);
}
const tokenOf = (url: string) => url.split("/join/")[1];

async function join(token: string, extra: Record<string, unknown> = {}) {
  const email = `${unique("gi")}@test.helix.invalid`;
  joinedEmails.push(email);
  const reply = await api("POST", `/join/${token}`, { body: { fullName: "Guest Joiner", email, password: PASSWORD, ...extra }, ip: newIp() });
  return { reply, email };
}
const row = async (email: string) =>
  (await db().query(`SELECT u.id, u.account_status, u.access_expires_at, r.kind FROM users u JOIN roles r ON r.id = u.role_id WHERE u.email = $1`, [email])).rows[0];

async function until<T>(read: () => Promise<T>, done: (value: T) => boolean, ms = 15_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const value = await read();
    if (done(value) || Date.now() > end) return value;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

describe("guest invite links", () => {
  let boss: Client;
  let open: string, secret: string;

  beforeAll(async () => {
    boss = await owner();
    open = (await boss.post("/channels", { name: unique("gi-open"), kind: "public" })).data.id;
    secret = (await boss.post("/channels", { name: unique("gi-secret"), kind: "private", memberIds: [] })).data.id;
    await setGuestsAllowed(true);
  });
  afterAll(async () => {
    await setGuestsAllowed(false);
    await db().query(`DELETE FROM users WHERE email = ANY($1::text[])`, [joinedEmails]);
  });

  it("is refused while guest accounts are turned off", async () => {
    await setGuestsAllowed(false);
    const made = await boss.post("/invites", { guest: { channelIds: [open], accessDays: 30 } });
    expect(made.status).toBe(422);
    expect(made.data.code).toBe("guests_not_allowed");
    await setGuestsAllowed(true);
  });

  it("cannot name a private channel, a channel that does not exist, or someone else's", async () => {
    for (const channelIds of [[secret], ["ch_does_not_exist"], [open, secret]]) {
      const made = await boss.post("/invites", { guest: { channelIds, accessDays: 30 } });
      expect(made.status).toBe(422);
      expect(made.data.code).toBe("unknown_channels");
    }
  });

  it("makes a guest in exactly the named channels, with access that ends N days after joining", async () => {
    const made = await boss.post("/invites", { guest: { channelIds: [open], accessDays: 30 }, maxUses: 1 });
    expect(made.status).toBe(201);
    expect(made.data.link).toMatchObject({ guest: true, accessDays: 30 });
    const token = tokenOf(made.data.url);

    const preview = await api("GET", `/join/${token}`, { ip: newIp() });
    expect(preview.data).toMatchObject({ guest: true, accessDays: 30 });
    expect(preview.data.channelNames).toHaveLength(1);

    const { reply, email } = await join(token);
    expect(reply.status).toBe(201);
    const person = await row(email);
    expect(person.kind).toBe("guest");
    // counted from joining: about 30 days from now
    const days = (new Date(person.access_expires_at).getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(29.9);
    expect(days).toBeLessThan(30.1);

    const inChannels = (await db().query(`SELECT channel_id FROM channel_members WHERE user_id = $1`, [person.id])).rows.map((r) => r.channel_id);
    expect(inChannels).toEqual([open]); // not #general, nothing else
  });

  describe("private channels, named on purpose", () => {
    const inChannels = async (id: string) => (await db().query(`SELECT channel_id FROM channel_members WHERE user_id = $1`, [id])).rows.map((r) => r.channel_id as string);

    // each test has its own maker: invite links are limited to 10 an hour per person
    const maker = async () => (await createUser("admin", unique("Gi Maker"))).signIn();

    it("needs the maker to say they know, and to be a member of each private channel", async () => {
      const boss = await maker();
      const mine = (await boss.post("/channels", { name: unique("gi-mine"), kind: "private", memberIds: [] })).data.id as string;
      const stranger = await createUser("member", "Gi Stranger");
      const theirs = (await (await stranger.signIn()).post("/channels", { name: unique("gi-theirs"), kind: "private", memberIds: [] })).data.id as string;
      const guest = { channelIds: [open], accessDays: 7 };
      // not confirmed
      const unconfirmed = await boss.post("/invites", { guest: { ...guest, privateChannelIds: [mine] } });
      expect([unconfirmed.status, unconfirmed.data.code]).toEqual([422, "confirm_private"]);
      // confirmed, but a channel the maker is not in
      const notIn = await boss.post("/invites", { guest: { ...guest, privateChannelIds: [theirs], confirmPrivate: true } });
      expect([notIn.status, notIn.data.code]).toEqual([422, "unknown_channels"]);
      expect((await boss.post("/invites", { guest: { ...guest, privateChannelIds: [mine, theirs], confirmPrivate: true } })).status).toBe(422);
      // a public channel passed as private, and a missing one
      expect((await boss.post("/invites", { guest: { ...guest, privateChannelIds: [open], confirmPrivate: true } })).status).toBe(422);
      expect((await boss.post("/invites", { guest: { ...guest, privateChannelIds: ["ch_nope"], confirmPrivate: true } })).status).toBe(422);
      // allowed
      const ok = await boss.post("/invites", { guest: { ...guest, privateChannelIds: [mine], confirmPrivate: true } });
      expect(ok.status, JSON.stringify(ok.data)).toBe(201);
      expect(ok.data.link.privateChannelNames).toHaveLength(1);
      const audit = await db().query(`SELECT 1 FROM audit_log WHERE action = 'invite.link_created' AND target LIKE '%PRIVATE:%' ORDER BY created_at DESC LIMIT 1`);
      expect(audit.rowCount).toBe(1);
    });

    it("brings the guest into the public and the named private channels, and says so before they join", async () => {
      const boss = await maker();
      const mine = (await boss.post("/channels", { name: unique("gi-in"), kind: "private", memberIds: [] })).data.id as string;
      const other = (await boss.post("/channels", { name: unique("gi-other"), kind: "private", memberIds: [] })).data.id as string;
      const made = await boss.post("/invites", { guest: { channelIds: [open], privateChannelIds: [mine], confirmPrivate: true, accessDays: 7 }, maxUses: 2 });
      const token = tokenOf(made.data.url);
      const preview = await api("GET", `/join/${token}`, { ip: newIp() });
      expect(preview.data.privateChannelNames).toHaveLength(1);
      expect(preview.data.channelNames).toHaveLength(2);
      // the joiner cannot add a channel of their own choosing
      const { reply, email } = await join(token, { privateChannelIds: [other], channelIds: [other] });
      expect(reply.status).toBe(201);
      const person = await row(email);
      expect((await inChannels(person.id)).sort()).toEqual([open, mine].sort());
    });

    it("stops working for a private channel the moment its maker is no longer in it", async () => {
      const boss = await maker();
      const mine = (await boss.post("/channels", { name: unique("gi-left"), kind: "private", memberIds: [] })).data.id as string;
      const made = await boss.post("/invites", { guest: { channelIds: [open], privateChannelIds: [mine], confirmPrivate: true, accessDays: 7 }, maxUses: 5 });
      const token = tokenOf(made.data.url);
      await db().query(`DELETE FROM channel_members WHERE channel_id = $1`, [mine]); // the maker has left
      const preview = await api("GET", `/join/${token}`, { ip: newIp() });
      expect(preview.data.privateChannelNames).toHaveLength(0);
      const { reply, email } = await join(token);
      expect(reply.status).toBe(201);
      expect(await inChannels((await row(email)).id)).toEqual([open]);
    });

    it("never turns a channel that was public when the link was made into a way into a private one", async () => {
      const boss = await maker();
      const later = (await boss.post("/channels", { name: unique("gi-flip"), kind: "public" })).data.id as string;
      const made = await boss.post("/invites", { guest: { channelIds: [later], accessDays: 7 }, maxUses: 1 });
      await db().query(`UPDATE channels SET kind = 'private' WHERE id = $1`, [later]);
      const { reply, email } = await join(tokenOf(made.data.url));
      expect(reply.status).toBe(201);
      expect(await inChannels((await row(email)).id)).toEqual([]);
    });
  });

  it("takes the role from the server, whatever the request says", async () => {
    const ownerRole = (await db().query(`SELECT id FROM roles WHERE kind = 'owner' LIMIT 1`)).rows[0].id;
    const made = await boss.post("/invites", { guest: { channelIds: [open], accessDays: 7 }, maxUses: 1 });
    const { reply, email } = await join(tokenOf(made.data.url), { roleId: ownerRole, role: "owner", accessDays: 9999, channelIds: [secret] });
    expect(reply.status).toBe(201);
    const person = await row(email);
    expect(person.kind).toBe("guest");
    expect(person.access_expires_at.getTime()).toBeLessThan(Date.now() + 8 * 86_400_000);
    const inChannels = (await db().query(`SELECT channel_id FROM channel_members WHERE user_id = $1`, [person.id])).rows.map((r) => r.channel_id);
    expect(inChannels).not.toContain(secret);
  });

  it("leaves an ordinary link exactly as it was: a member, with no end date", async () => {
    const made = await boss.post("/invites", { maxUses: 1 });
    expect(made.data.link).toMatchObject({ guest: false, accessDays: null });
    const { reply, email } = await join(tokenOf(made.data.url));
    expect(reply.status).toBe(201);
    const person = await row(email);
    expect(person.kind).toBe("member");
    expect(person.access_expires_at).toBeNull();
  });

  it("never gives a session that outlasts the access", async () => {
    const made = await boss.post("/invites", { guest: { channelIds: [open], accessDays: 7 }, maxUses: 1 });
    const { email } = await join(tokenOf(made.data.url));
    const person = await row(email);
    await db().query(`UPDATE users SET access_expires_at = now() + interval '2 minutes' WHERE id = $1`, [person.id]);
    await signIn(email, PASSWORD, {}, newIp());
    const session = (await db().query(`SELECT expires_at FROM sessions WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1`, [person.id])).rows[0];
    expect(new Date(session.expires_at).getTime()).toBeLessThanOrEqual(new Date((await row(email)).access_expires_at).getTime() + 1_000);
  });

  it("stops working when the access ends — sessions included — and stays stopped until an administrator reinstates it", async () => {
    const made = await boss.post("/invites", { guest: { channelIds: [open], accessDays: 7 }, maxUses: 1 });
    const { email } = await join(tokenOf(made.data.url));
    const person = await row(email);
    const ip = newIp();
    const client = await signIn(email, PASSWORD, {}, ip);
    expect((await client.get("/auth/me")).status).toBe(200);

    await db().query(`UPDATE users SET access_expires_at = now() - interval '1 minute' WHERE id = $1`, [person.id]);
    const after = await until(async () => (await row(email)).account_status, (status) => status === "deactivated");
    expect(after).toBe("deactivated");

    expect((await client.get("/auth/me")).status).toBe(401); // the session they already had
    const again = await api("POST", "/auth/login", { body: { email, password: PASSWORD }, ip });
    expect(again.status).toBe(403);
    expect(again.data.code).toBe("account_deactivated");
    const logged = await db().query(`SELECT 1 FROM audit_log WHERE action = 'user.access_expired' AND actor_id = $1`, [person.id]);
    expect(logged.rowCount).toBe(1);

    // Reinstating clears the end date, so the next sweep does not switch them off again.
    expect((await boss.put(`/admin/users/${person.id}/status`, { status: "active" })).status).toBe(204);
    expect((await row(email)).access_expires_at).toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 3_000));
    expect((await row(email)).account_status).toBe("active");
    expect((await signIn(email, PASSWORD, {}, ip)).userId).toBe(person.id);
  });
});
