import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { api, createUser, db, owner, type Client } from "./helpers";
import { revokeAllSessions } from "../../server/lib/session-store";
import { startFakeFcm } from "./fake-fcm";

const PORT = Number(process.env.TEST_FCM_PORT);
const KEY = process.env.TEST_FCM_PUBLIC_KEY as string;
const available = Boolean(PORT && KEY);

const unique = () => Math.random().toString(36).slice(2, 12);
const tokenFor = (prefix: string) => `${prefix}-${unique()}${unique()}:APA91b${unique()}`;
const register = (client: Client, token: string, platform = "android") => client.post("/users/me/devices", { platform, token });
const waitFor = async (check: () => boolean, ms = 6000) => {
  const end = Date.now() + ms;
  while (Date.now() < end && !check()) await new Promise((resolve) => setTimeout(resolve, 100));
  return check();
};
const awake = async (client: Client) => {
  const current = (await client.get("/users/me/preferences")).data.notifications as Record<string, unknown>;
  await client.patch("/users/me/preferences", { notifications: { ...current, doNotDisturb: { enabled: false, from: "20:00", to: "08:00" } } });
};

describe("notifications to the native phone apps: the API", () => {
  it("stores a phone's token, lists it, turns it off by id or by token, and refuses anyone not signed in", async () => {
    expect((await api("POST", "/users/me/devices", { body: { platform: "ios", token: tokenFor("a") } })).status).toBe(401);
    const client = await (await createUser("member")).signIn();
    const token = tokenFor("ios");
    const made = await register(client, token, "ios");
    expect(made.status, JSON.stringify(made.data)).toBe(201);
    const list = (await client.get("/users/me/devices")).data as { id: string; platform: string }[];
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: made.data.id, platform: "ios" });
    expect(JSON.stringify(list)).not.toContain(token); // the token itself is not handed back
    expect((await client.delete(`/users/me/devices/${made.data.id}`)).status).toBe(204);
    expect((await client.delete(`/users/me/devices/${made.data.id}`)).status).toBe(404);
    await register(client, token);
    expect((await client.call("DELETE", "/users/me/devices", { token })).status).toBe(204);
    expect((await client.get("/users/me/devices")).data).toEqual([]);
  });

  it("refuses a token that is not what Firebase makes, and a platform it does not know", async () => {
    const client = await (await createUser("member")).signIn();
    for (const body of [{ platform: "android", token: "short" }, { platform: "android", token: "a b c d e f g h i j k l m n o p q r" }, { platform: "android", token: "x".repeat(5000) }, { platform: "windows", token: tokenFor("w") }, {}]) {
      expect((await client.post("/users/me/devices", body)).status, JSON.stringify(body).slice(0, 60)).toBe(400);
    }
    expect((await client.get("/users/me/devices")).data).toEqual([]);
  });

  it("keeps people apart: nobody lists or removes another's phone, and a phone follows whoever signed in last", async () => {
    const alice = await (await createUser("member")).signIn();
    const bob = await (await createUser("member")).signIn();
    const token = tokenFor("shared");
    const mine = await register(alice, token);
    expect((await bob.delete(`/users/me/devices/${mine.data.id}`)).status).toBe(404);
    expect((await bob.call("DELETE", "/users/me/devices", { token })).status).toBe(204); // not his: removes nothing
    expect((await alice.get("/users/me/devices")).data).toHaveLength(1);
    await register(bob, token); // the same phone, now Bob's
    expect((await alice.get("/users/me/devices")).data).toEqual([]);
    expect((await bob.get("/users/me/devices")).data).toHaveLength(1);
  });

  it("forgets a person's phones when their sessions are ended everywhere, and when they are deactivated", async () => {
    const lost = await createUser("member");
    const lostClient = await lost.signIn();
    await register(lostClient, tokenFor("lost"));
    expect((await lostClient.get("/users/me/devices")).data).toHaveLength(1);
    await revokeAllSessions(lost.id); // a password reset, sign out everywhere, a leaver
    expect((await db().query(`SELECT 1 FROM device_tokens WHERE user_id = $1`, [lost.id])).rowCount).toBe(0);

    const leaver = await createUser("member");
    const leaverClient = await leaver.signIn();
    await register(leaverClient, tokenFor("leaver"));
    const boss = await owner();
    expect((await boss.put(`/admin/users/${leaver.id}/status`, { status: "deactivated" })).status).toBeLessThan(300);
    expect((await db().query(`SELECT 1 FROM device_tokens WHERE user_id = $1`, [leaver.id])).rowCount).toBe(0);
  });

  it("keeps at most ten phones, dropping the oldest", async () => {
    const client = await (await createUser("member")).signIn();
    for (let i = 0; i < 12; i++) await register(client, tokenFor(`m${i}`));
    expect((await client.get("/users/me/devices")).data).toHaveLength(10);
  });
});

describe.runIf(available)("notifications to the native phone apps: delivery through Firebase", () => {
  let fcm: Awaited<ReturnType<typeof startFakeFcm>>;
  beforeAll(async () => { fcm = await startFakeFcm(PORT, KEY); });
  afterAll(() => new Promise<void>((resolve) => fcm?.server.close(() => resolve())));

  it("sends the test notification to the phone, signed in as the service account, with the message in the right shape", async () => {
    const client = await (await createUser("member")).signIn();
    const token = tokenFor("ok");
    await register(client, token);
    const mark = fcm.calls.length;
    const reply = await client.post("/users/me/push/test", {});
    expect(reply.data.sent).toBe(1);
    const call = fcm.calls.slice(mark).find((c) => c.body.message?.token === token)!;
    expect(call, "Firebase was sent the message").toBeTruthy();
    expect(call.path).toBe("/v1/projects/helix-test/messages:send");
    expect(call.authorization).toMatch(/^Bearer fake-access-\d+$/);
    expect(call.body.message.notification.title).toBe("Notifications are on");
    expect(call.body.message.data).toEqual({ url: "/workspace", tag: "helix-test" });
    expect(fcm.state.badSignatures).toBe(0);
    const row = await db().query(`SELECT last_sent_at, failures FROM device_tokens WHERE token = $1`, [token]);
    expect(row.rows[0].last_sent_at).not.toBeNull();
  });

  it("asks Google for an access token once and reuses it, and asks again if Firebase refuses it", async () => {
    const client = await (await createUser("member")).signIn();
    await register(client, tokenFor("reuse"));
    await client.post("/users/me/push/test", {});
    const before = fcm.state.tokensIssued;
    await client.post("/users/me/push/test", {});
    await client.post("/users/me/push/test", {});
    expect(fcm.state.tokensIssued, "reused").toBe(before);
    fcm.state.rejectNextBearer = true;
    await client.post("/users/me/push/test", {}); // refused (401)
    await client.post("/users/me/push/test", {}); // a new token is fetched
    expect(fcm.state.tokensIssued).toBe(before + 1);
  });

  it("forgets a phone Firebase says is gone, and counts failures for one that is merely broken", async () => {
    const client = await (await createUser("member")).signIn();
    await register(client, tokenFor("gone"));
    const broken = tokenFor("broken");
    await register(client, broken);
    const reply = await client.post("/users/me/push/test", {});
    expect(reply.data.sent).toBe(0);
    const left = (await db().query(`SELECT token, failures FROM device_tokens WHERE user_id = (SELECT id FROM users WHERE email = $1)`, [(await client.get("/auth/me")).data.email])).rows;
    expect(left.map((r: any) => r.token)).toEqual([broken]);
    expect(left[0].failures).toBe(1);
    for (let i = 0; i < 4; i++) await client.post("/users/me/push/test", {});
    expect((await client.get("/users/me/devices")).data, "dropped after five failures in a row").toEqual([]);
  });

  it("notifies a phone about a direct message with the sender's name, and not the sender's own phone", async () => {
    const ada = await (await createUser("member", "Ada Phone")).signIn();
    const bea = await createUser("member", "Bea Phone");
    const beaClient = await bea.signIn();
    await awake(beaClient);
    const beaToken = tokenFor("bea");
    const adaToken = tokenFor("ada");
    await register(beaClient, beaToken, "ios");
    await register(ada, adaToken);
    const dm = await ada.post("/dms", { userId: bea.id });
    const mark = fcm.calls.length;
    expect((await ada.post(`/channels/${dm.data.id}/messages`, { body: "got a minute?" })).status).toBe(201);
    expect(await waitFor(() => fcm.calls.slice(mark).some((c) => c.body.message.token === beaToken))).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 600));
    const mine = fcm.calls.slice(mark);
    expect(mine.filter((c) => c.body.message.token === beaToken)).toHaveLength(1);
    expect(mine.find((c) => c.body.message.token === beaToken)!.body.message.notification).toMatchObject({ title: "Ada Phone", body: "got a minute?" });
    expect(mine.some((c) => c.body.message.token === adaToken)).toBe(false);
  });
});
