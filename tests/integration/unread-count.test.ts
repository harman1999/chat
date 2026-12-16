import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createUser, db, owner, unique, type Client } from "./helpers";

/**
 * The workspace's unread count (shown on the workspace tile, and part of the opening request) is what the person has not read, across the
 * channels they are in: other people's messages after they last read, not their own, not replies in threads, not deleted ones. It is
 * counted channel by channel with the channel's index; written as one join over every message it read the whole table on every opening.
 */
describe("the workspace unread count", () => {
  let boss: Client;
  let a: string, b: string, outside: string;

  beforeAll(async () => {
    boss = await owner();
    const make = async (label: string) => (await boss.post("/channels", { name: unique(label), kind: "public" })).data.id as string;
    [a, b, outside] = [await make("uc-a"), await make("uc-b"), await make("uc-out")];
  });
  afterAll(async () => {
    await db().query(`DELETE FROM channels WHERE id = ANY($1::text[])`, [[a, b, outside]]);
  });

  const unread = async (client: Client) => (await client.get("/workspaces")).data[0].unreadCount as number;
  const inBootstrap = async (client: Client) => (await client.get("/bootstrap")).data.workspaces[0].unreadCount as number;

  it("counts other people's new messages in the person's channels, and only those", async () => {
    const me = await createUser("member");
    const mine = await me.signIn();
    for (const id of [a, b]) await boss.post(`/channels/${id}/members`, { userIds: [me.id] });
    await mine.post(`/channels/${a}/read`, {});
    await mine.post(`/channels/${b}/read`, {});
    expect(await unread(mine)).toBe(0);

    for (const [id, body] of [[a, "one"], [a, "two"], [b, "three"]]) {
      const sent = await boss.post(`/channels/${id}/messages`, { body });
      expect(sent.status, JSON.stringify(sent.data)).toBeLessThan(300);
    }
    expect(await unread(mine)).toBe(3);
    expect(await inBootstrap(mine)).toBe(3); // the opening request says the same

    // their own message is not counted, and posting in a channel marks it read (as it always has): channel a's two go, channel b's one stays
    await mine.post(`/channels/${a}/messages`, { body: "mine" });
    expect(await unread(mine)).toBe(1);
    // ...and one of their own that arrives after they last read (another device, a scheduled send) is not counted either
    await db().query(`INSERT INTO messages (id, channel_id, author_id, body) VALUES ($1, $2, $3, 'from my phone')`, [`msg_${unique("own")}`, b, me.id]);
    expect(await unread(mine)).toBe(1);
    // not a reply in a thread
    const root = (await boss.post(`/channels/${b}/messages`, { body: "root" })).data.id as string;
    expect(await unread(mine)).toBe(2);
    await boss.post(`/messages/${root}/replies`, { body: "a reply" });
    expect(await unread(mine)).toBe(2);
    // not a deleted message
    const gone = (await boss.post(`/channels/${a}/messages`, { body: "oops" })).data.id as string;
    expect(await unread(mine)).toBe(3);
    expect((await boss.delete(`/messages/${gone}`)).status).toBeLessThan(300);
    expect(await unread(mine)).toBe(2);
    // not a channel they are not in
    await boss.post(`/channels/${outside}/messages`, { body: "elsewhere" });
    expect(await unread(mine)).toBe(2);

    // reading one channel takes its messages off, and only its
    await mine.post(`/channels/${a}/read`, {});
    expect(await unread(mine)).toBe(2);
    await mine.post(`/channels/${b}/read`, {});
    expect(await unread(mine)).toBe(0);
  });

  it("is a different number for each person: the same messages, read at different times", async () => {
    const early = await createUser("member");
    const late = await createUser("member");
    const [earlyClient, lateClient] = [await early.signIn(), await late.signIn()];
    for (const who of [early, late]) await boss.post(`/channels/${a}/members`, { userIds: [who.id] });
    await earlyClient.post(`/channels/${a}/read`, {});
    await boss.post(`/channels/${a}/messages`, { body: "before the second person reads" });
    await lateClient.post(`/channels/${a}/read`, {});
    await boss.post(`/channels/${a}/messages`, { body: "after both" });
    expect(await unread(earlyClient)).toBe(2);
    expect(await unread(lateClient)).toBe(1);
  });
});
