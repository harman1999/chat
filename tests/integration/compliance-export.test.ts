import { describe, expect, it } from "vitest";
import { createUser, db, newIp, OWNER, owner, signIn, unique, type Client } from "./helpers";

/** The compliance export: every message in a range, as newline-delimited JSON. */

type Rec = { id: string; body: string; channelId: string; channelKind: string; authorEmail: string; deletedAt: string | null; threadRootId: string | null; versions: { reason: string; body: string }[]; attachments: unknown[] };
const lines = (data: unknown): Rec[] => (typeof data === "string" ? data.trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : data ? [data as Rec] : []);

async function room(client: Client, memberIds: string[] = []) {
  const made = await client.post("/channels", { name: unique("export"), kind: "private", memberIds });
  expect(made.status).toBe(201);
  return made.data.id as string;
}
const send = async (c: Client, channelId: string, body: string, extra: Record<string, unknown> = {}) => (await c.post(`/channels/${channelId}/messages`, { body, ...extra })).data.id as string;

// The export is the Owner's (an Administrator with the settings permission is refused). A session of its own for each test: the export has
// a rate limit per session, and the last test counts it.
const exporter = () => signIn(OWNER.email, OWNER.password, {}, newIp());

describe("compliance export", () => {
  it("lists a channel's messages oldest first, with who wrote them, and includes deleted ones", async () => {
    const admin = await exporter();
    const author = await createUser("member");
    const a = await author.signIn();
    const channelId = await room(a);
    const first = await send(a, channelId, "one");
    const second = await send(a, channelId, "two");
    const reply = await send(a, channelId, "three", { threadRootId: first });
    await a.delete(`/messages/${second}`);

    const out = await admin.get(`/admin/compliance-export?channelId=${channelId}`);
    expect(out.status).toBe(200);
    expect(out.headers.get("content-type")).toContain("application/x-ndjson");
    expect(out.headers.get("content-disposition")).toContain("attachment");
    const records = lines(out.data);
    expect(records.map((r) => r.id)).toEqual([first, second, reply]);
    expect(records[0]).toMatchObject({ body: "one", authorEmail: author.email, channelKind: "private" });
    expect(records[1].deletedAt).not.toBeNull();
    expect(records[2].threadRootId).toBe(first);
  });

  it("narrows by author and by date, and rejects a bad date", async () => {
    const admin = await exporter();
    const a = await createUser("member");
    const b = await createUser("member");
    const ca = await a.signIn(); const cb = await b.signIn();
    const channelId = await room(ca, [b.id]);
    const mine = await send(ca, channelId, "a");
    const theirs = await send(cb, channelId, "b");
    await db().query(`UPDATE messages SET created_at = '2001-02-03T04:05:06Z' WHERE id = $1`, [mine]);

    const byAuthor = lines((await admin.get(`/admin/compliance-export?channelId=${channelId}&userId=${b.id}`)).data);
    expect(byAuthor.map((r) => r.id)).toEqual([theirs]);
    const old = lines((await admin.get(`/admin/compliance-export?channelId=${channelId}&to=2002-01-01`)).data);
    expect(old.map((r) => r.id)).toEqual([mine]);
    const recent = lines((await admin.get(`/admin/compliance-export?channelId=${channelId}&from=2002-01-01`)).data);
    expect(recent.map((r) => r.id)).toEqual([theirs]);
    expect((await admin.get("/admin/compliance-export?from=yesterday-ish")).status).toBe(400);
  });

  it("covers direct messages, and carries what a legal hold kept", async () => {
    const boss = await owner();
    const admin = await exporter();
    const a = await createUser("member");
    const b = await createUser("member");
    const ca = await a.signIn();
    const dm = await ca.post("/dms", { userId: b.id });
    expect(dm.status).toBeLessThan(300);
    const channelId = (dm.data.id ?? dm.data.channelId) as string;
    const id = await send(ca, channelId, "private words");
    const hold = await boss.post("/admin/legal-holds", { name: unique("case"), scope: "channels", channelIds: [channelId] });
    await ca.patch(`/messages/${id}`, { body: "other words" });

    const records = lines((await admin.get(`/admin/compliance-export?channelId=${channelId}`)).data);
    expect(records).toHaveLength(1);
    expect(records[0].channelKind).toBe("dm");
    expect(records[0].versions).toEqual([expect.objectContaining({ reason: "edited", body: "private words" })]);
    await boss.delete(`/admin/legal-holds/${hold.data.id}`);
  });

  it("pages through more messages than one batch, with none missed or repeated", async () => {
    const admin = await exporter();
    const a = await createUser("member");
    const ca = await a.signIn();
    const channelId = await room(ca);
    const id = (n: number) => `m_exp_${unique("x")}_${n}`;
    const ids = Array.from({ length: 1203 }, (_, n) => id(n));
    // Many with the very same timestamp: the cursor must break the tie by id.
    await db().query(
      `INSERT INTO messages (id, channel_id, author_id, kind, body, created_at)
       SELECT x, $2, $3, 'text', 'bulk', '2005-05-05T05:05:05Z' FROM unnest($1::text[]) AS x`,
      [ids, channelId, a.id],
    );
    const records = lines((await admin.get(`/admin/compliance-export?channelId=${channelId}`)).data);
    expect(records).toHaveLength(1203);
    expect(new Set(records.map((r) => r.id)).size).toBe(1203);
    expect(records.map((r) => r.id)).toEqual([...ids].sort());
  });

  it("is the Owner's alone, and is audited", async () => {
    const member = await (await createUser("member")).signIn();
    expect((await member.get("/admin/compliance-export")).status).toBe(403);
    const administrator = await (await createUser("admin")).signIn();
    const refused = await administrator.get("/admin/compliance-export?userId=nobody");
    expect(refused.status).toBe(403);
    expect(refused.data.code).toBe("owner_only");
    const boss = await exporter();
    expect((await boss.get("/admin/compliance-export?userId=nobody")).status).toBe(200);
    const row = (await db().query(`SELECT target, actor_id FROM audit_log WHERE action = 'compliance.exported' AND actor_id = $1 AND target LIKE '%author nobody%'`, [boss.userId])).rows;
    expect(row.length).toBeGreaterThanOrEqual(1);
    expect(row[0].target).toContain("author nobody");
  });

  it("is rate limited", async () => {
    const c = await exporter();
    const statuses: number[] = [];
    for (let i = 0; i < 12; i += 1) statuses.push((await c.get("/admin/compliance-export?userId=nobody")).status);
    expect(statuses.slice(0, 10).every((s) => s === 200)).toBe(true);
    expect(statuses[11]).toBe(429);
  });
});
