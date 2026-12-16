import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { integrationsRepo } from "@server/repo/integrations";
import { OWNER, createUser, db, owner, unique, type Client, type TestUser } from "./helpers";

/**
 * Which outgoing webhooks hear a message. One made for the whole workspace hears public channels only; what is said in a private
 * channel or a direct message reaches an outside address only through a hook made for that very channel.
 */
describe("outgoing webhooks: which hear a message", () => {
  let boss: Client;
  let bossId = "";
  let workspaceId = "";
  let other: TestUser;
  let publicChannel = "";
  let privateChannel = "";
  let directMessage = "";
  const hooks: string[] = [];

  const hearing = async (channelId: string, body = "hello") => (await integrationsRepo.matchOutgoing(workspaceId, channelId, body)).map((h) => h.id);
  const hook = async (channelId: string | null, triggerWords: string[] = []) => {
    const { id } = await integrationsRepo.createOutgoing({ workspaceId, channelId, name: unique("hook"), targetUrl: "https://hooks.example.test/in", triggerWords, createdBy: bossId });
    hooks.push(id);
    return id;
  };

  beforeAll(async () => {
    boss = await owner();
    const row = (await db().query(`SELECT id, workspace_id FROM users WHERE email = $1`, [OWNER.email])).rows[0];
    bossId = row.id;
    workspaceId = row.workspace_id;
    other = await createUser("member");
    publicChannel = (await boss.post("/channels", { name: unique("ohpub"), kind: "public" })).data.id;
    privateChannel = (await boss.post("/channels", { name: unique("ohpriv"), kind: "private" })).data.id;
    directMessage = (await boss.post("/dms", { userId: other.id })).data.id;
    expect([publicChannel, privateChannel, directMessage].every(Boolean)).toBe(true);
  });

  afterAll(async () => {
    if (hooks.length) await db().query(`DELETE FROM outgoing_webhooks WHERE id = ANY($1::text[])`, [hooks]);
    await db().query(`DELETE FROM channels WHERE id = ANY($1::text[])`, [[publicChannel, privateChannel, directMessage].filter(Boolean)]);
  });

  it("a hook for the whole workspace hears a public channel, and not a private channel or a direct message", async () => {
    const whole = await hook(null);
    expect(await hearing(publicChannel)).toContain(whole);
    expect(await hearing(privateChannel)).not.toContain(whole);
    expect(await hearing(directMessage)).not.toContain(whole);
  });

  it("a hook made for one private channel or one direct message hears that one, and no other", async () => {
    const forPrivate = await hook(privateChannel);
    const forDirect = await hook(directMessage);
    expect(await hearing(privateChannel)).toContain(forPrivate);
    expect(await hearing(privateChannel)).not.toContain(forDirect);
    expect(await hearing(directMessage)).toContain(forDirect);
    expect(await hearing(publicChannel)).not.toContain(forPrivate);
    expect(await hearing(publicChannel)).not.toContain(forDirect);
  });

  it("still goes by trigger word, and by the hook being on", async () => {
    const worded = await hook(null, ["deploy"]);
    expect(await hearing(publicChannel, "deploy now")).toContain(worded);
    expect(await hearing(publicChannel, "hello")).not.toContain(worded);
    await db().query(`UPDATE outgoing_webhooks SET is_enabled = false WHERE id = $1`, [worded]);
    expect(await hearing(publicChannel, "deploy now")).not.toContain(worded);
  });
});
