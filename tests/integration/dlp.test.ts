import { afterAll, describe, expect, it } from "vitest";
import { createUser, db, owner, request, unique, type Client } from "./helpers";

/** Data-loss prevention: rules that block or flag what people send. */

const TAG = unique("zzdlp");
const CARD = "4242424242424242";
afterAll(async () => {
  await db().query(`DELETE FROM dlp_rules WHERE name LIKE $1`, [`${TAG}%`]);
});

async function room(client: Client) {
  const made = await client.post("/channels", { name: unique("dlp"), kind: "private", memberIds: [] });
  expect(made.status).toBe(201);
  return made.data.id as string;
}
const rule = (boss: Client, body: Record<string, unknown>) => boss.post("/admin/dlp", { name: `${TAG}-${unique("r")}`, action: "block", ...body });

describe("a blocking rule", () => {
  it("refuses a message with a card number, says why without repeating it, and lets other messages through", async () => {
    const boss = await owner();
    const made = await rule(boss, { builtin: "credit_card" });
    expect(made.status).toBe(201);
    const user = await (await createUser("member")).signIn();
    const channelId = await room(user);

    const blocked = await user.post(`/channels/${channelId}/messages`, { body: `my card is ${CARD}` });
    expect(blocked.status).toBe(422);
    expect(blocked.data.error?.code ?? blocked.data.code).toBe("dlp_blocked");
    expect(JSON.stringify(blocked.data)).not.toContain(CARD);
    expect((await user.post(`/channels/${channelId}/messages`, { body: "order number 1234567890123" })).status).toBe(201);
    const list = await user.get(`/channels/${channelId}/messages`);
    expect(JSON.stringify(list.data)).not.toContain(CARD);

    // Switched off, it lets the same message through.
    expect((await boss.patch(`/admin/dlp/${made.data.id}`, { enabled: false })).status).toBe(204);
    expect((await user.post(`/channels/${channelId}/messages`, { body: `my card is ${CARD}` })).status).toBe(201);
    await boss.delete(`/admin/dlp/${made.data.id}`);
  });

  it("also stops an edit that adds the data, and a webhook post", async () => {
    const boss = await owner();
    const made = await rule(boss, { builtin: "aws_access_key" });
    const user = await (await createUser("member")).signIn();
    const channelId = await room(user);
    const sent = await user.post(`/channels/${channelId}/messages`, { body: "clean" });
    expect(sent.status).toBe(201);
    expect((await user.patch(`/messages/${sent.data.id}`, { body: "now AKIAIOSFODNN7EXAMPLE" })).status).toBe(422);
    expect((await user.get(`/channels/${channelId}/messages`)).data.items?.[0]?.body ?? "clean").toBe("clean");

    const channel = await boss.post("/channels", { name: unique("hook"), kind: "public" });
    const bot = await boss.post("/admin/integrations/bots", { displayName: "Dlp bot", username: unique("dlpbot") });
    const hook = await boss.post("/admin/integrations/incoming-webhooks", { name: "t", channelId: channel.data.id, botUserId: bot.data.bot.id });
    const url = new URL(hook.data.url ?? hook.data.webhookUrl ?? hook.data.postUrl);
    expect((await request("POST", url.pathname, { body: { text: "leak AKIAIOSFODNN7EXAMPLE" }, ip: "10.9.9.8" })).status).toBe(422);
    expect((await request("POST", url.pathname, { body: { text: "all fine" }, ip: "10.9.9.8" })).status).toBe(201);
    await boss.delete(`/admin/dlp/${made.data.id}`);
  });

  it("makes a scheduled message fail when it comes due, rather than post it", async () => {
    const boss = await owner();
    const made = await rule(boss, { pattern: `${TAG}-secret` });
    const user = await (await createUser("member")).signIn();
    const channelId = await room(user);
    const when = new Date(Date.now() + 60_000).toISOString();
    const scheduled = await user.post(`/channels/${channelId}/scheduled`, { body: `${TAG}-secret inside`, sendAt: when });
    expect(scheduled.status).toBe(201);
    await db().query(`UPDATE scheduled_messages SET send_at = now() - interval '1 second' WHERE id = $1`, [scheduled.data.id]);
    const until = Date.now() + 20_000;
    let row: { status: string; failure: string | null } | undefined;
    while (Date.now() < until) {
      row = (await db().query(`SELECT status, failure FROM scheduled_messages WHERE id = $1`, [scheduled.data.id])).rows[0];
      if (row?.status === "failed") break;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    expect(row?.status).toBe("failed");
    expect(row?.failure).toContain("sensitive data");
    expect((await db().query(`SELECT 1 FROM messages WHERE channel_id = $1`, [channelId])).rowCount).toBe(0);
    await boss.delete(`/admin/dlp/${made.data.id}`);
  });
});

describe("a flag-only rule", () => {
  it("lets the message through and records that it matched, without the matched text", async () => {
    const boss = await owner();
    const made = await rule(boss, { pattern: `${TAG}-codename`, action: "flag" });
    const author = await createUser("member");
    const user = await author.signIn();
    const channelId = await room(user);
    const sent = await user.post(`/channels/${channelId}/messages`, { body: `talking about ${TAG}-codename` });
    expect(sent.status).toBe(201);
    const until = Date.now() + 10_000;
    let rows: { target: string }[] = [];
    while (Date.now() < until && rows.length === 0) {
      rows = (await db().query(`SELECT target FROM audit_log WHERE action = 'dlp.flagged' AND actor_id = $1`, [author.id])).rows;
      if (rows.length === 0) await new Promise((resolve) => setTimeout(resolve, 300));
    }
    expect(rows).toHaveLength(1);
    expect(rows[0].target).toContain(sent.data.id);
    expect(rows[0].target).not.toContain("codename");
    await boss.delete(`/admin/dlp/${made.data.id}`);
  });
});

describe("managing rules", () => {
  it("is for people with the settings permission, validates input, and is audited", async () => {
    const boss = await owner();
    const member = await (await createUser("member")).signIn();
    expect((await member.get("/admin/dlp")).status).toBe(403);
    expect((await rule(member, { builtin: "credit_card" })).status).toBe(403);
    expect((await rule(boss, { builtin: "nonsense" })).status).toBe(422);
    expect((await rule(boss, { pattern: "(a+)+$" })).status).toBe(422);
    expect((await rule(boss, { pattern: "[" })).status).toBe(422);
    expect((await rule(boss, {})).status).toBe(400);
    expect((await rule(boss, { builtin: "credit_card", pattern: "x" })).status).toBe(400);
    expect((await boss.patch("/admin/dlp/dlp_nope", { enabled: false })).status).toBe(404);
    expect((await boss.delete("/admin/dlp/dlp_nope")).status).toBe(404);

    const made = await rule(boss, { builtin: "us_ssn", action: "flag" });
    const listed = await boss.get("/admin/dlp");
    expect(listed.data.rules.find((r: { id: string }) => r.id === made.data.id)).toMatchObject({ builtin: "us_ssn", action: "flag", enabled: true });
    expect(listed.data.builtins.map((b: { id: string }) => b.id)).toContain("credit_card");
    expect((await boss.delete(`/admin/dlp/${made.data.id}`)).status).toBe(204);
    const actions = (await db().query(`SELECT action FROM audit_log WHERE action LIKE 'dlp.rule_%' ORDER BY created_at DESC LIMIT 10`)).rows.map((r) => r.action);
    expect(actions).toEqual(expect.arrayContaining(["dlp.rule_added", "dlp.rule_removed"]));
  });
});
