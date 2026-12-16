import { describe, expect, it } from "vitest";
import { createUser, mailbox, unique, type Client, type TestUser } from "./helpers";

/** Email about thread replies and watch words (the in-between of "mention" and "everything"). */

const AWAKE = { doNotDisturb: { enabled: false, from: "20:00", to: "08:00" } };
async function person(name: string, over: Record<string, unknown> = {}) {
  const user = await createUser("member", name);
  const client = await user.signIn();
  const current = (await client.get("/users/me/preferences")).data.notifications as Record<string, unknown>;
  const set = await client.patch("/users/me/preferences", { notifications: { ...current, ...AWAKE, ...over } });
  expect(set.status).toBeLessThan(300);
  return { user, client };
}
async function channelWith(maker: Client, members: TestUser[]) {
  const made = await maker.post("/channels", { name: unique("note"), kind: "private", memberIds: members.map((m) => m.id) });
  expect(made.status).toBe(201);
  return made.data.id as string;
}
const say = (client: Client, channelId: string, body: string, threadRootId?: string) =>
  client.post(`/channels/${channelId}/messages`, { body, ...(threadRootId ? { threadRootId } : {}) });

describe("email for replies in a thread you follow", () => {
  it("goes to followers (not to people who are not following, or who turned thread replies off)", async () => {
    const a = await person("Ann Thread");
    const b = await person("Ben Thread");
    const off = await person("Off Thread", { threadReplies: false });
    const bystander = await person("By Stander");
    const channelId = await channelWith(a.client, [b.user, off.user, bystander.user]);
    await mailbox.clear();

    const root = await say(a.client, channelId, "kicking this off");
    expect((await say(a.client, channelId, "and a first note", root.data.id)).status).toBe(201); // Ann follows her own thread
    expect((await say(off.client, channelId, "me too", root.data.id)).status).toBe(201); // follows, but has replies switched off
    await mailbox.clear();
    expect((await say(b.client, channelId, "agreed, shipping it", root.data.id)).status).toBe(201);

    const mails = await mailbox.all();
    expect(mailbox.has(mails, /replied in a thread you follow in #/, a.user.email)).toBe(true);
    expect(mailbox.has(mails, /replied in a thread/, off.user.email)).toBe(false);
    expect(mailbox.has(mails, /replied in a thread/, bystander.user.email)).toBe(false);
    expect(mailbox.has(mails, /replied in a thread/, b.user.email)).toBe(false); // not the author of the reply
  });
});

describe("email for a watch word", () => {
  it("goes to people who watch the word, and only to them", async () => {
    const a = await person("Ann Word");
    const watcher = await person("Wes Watcher", { keywords: ["Deploy"] });
    const other = await person("Olly Other", { keywords: ["lunch"] });
    const none = await person("Nina None");
    const channelId = await channelWith(a.client, [watcher.user, other.user, none.user]);
    await mailbox.clear();

    expect((await say(a.client, channelId, "time to deploy the new build!")).status).toBe(201);
    const mails = await mailbox.all();
    expect(mailbox.has(mails, /wrote "Deploy" in #/, watcher.user.email)).toBe(true);
    expect(mailbox.has(mails, "wrote", other.user.email)).toBe(false);
    expect(mailbox.has(mails, "wrote", none.user.email)).toBe(false);
    expect(mailbox.has(mails, "wrote", a.user.email)).toBe(false);
  });

  it("does not email someone who is not in the channel, or who set channel notifications to Nothing", async () => {
    const a = await person("Ann Guard");
    const muted = await person("Mia Muted", { keywords: ["deploy"], channelLevel: "none" });
    const outside = await person("Otto Outside", { keywords: ["deploy"] });
    const channelId = await channelWith(a.client, [muted.user]);
    await mailbox.clear();
    expect((await say(a.client, channelId, "deploy day")).status).toBe(201);
    const mails = await mailbox.all();
    expect(mailbox.has(mails, "wrote", muted.user.email)).toBe(false);
    expect(mailbox.has(mails, "wrote", outside.user.email)).toBe(false);
  });

  it("is one email when it is also a mention (the mention wins)", async () => {
    const a = await person("Ann Both");
    const both = await person("Bo Both", { keywords: ["deploy"] });
    const channelId = await channelWith(a.client, [both.user]);
    const handle = (await both.client.get("/auth/me")).data.username as string;
    await mailbox.clear();
    expect((await say(a.client, channelId, `@${handle} please deploy`)).status).toBe(201);
    const mails = (await mailbox.all()).filter((mail) => mail.to.includes(both.user.email));
    expect(mails).toHaveLength(1);
    expect(mails[0].subject).toContain("mentioned you");
  });
});
