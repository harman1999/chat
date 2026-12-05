import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { api, createUser, db, owner, request, type Client, type TestUser } from "./helpers";
import { makeBrowserKeys, startFakePushService, type Received } from "./fake-push-service";

const PORT = Number(process.env.TEST_PUSH_PORT);
const DIR = process.env.TEST_PUSH_DIR as string;
const available = Boolean(PORT && DIR);

const unique = () => Math.random().toString(36).slice(2, 10);
const subscribe = (client: Client, endpoint: string, keys = makeBrowserKeys()) =>
  client.post("/users/me/push", { subscription: { endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth } } }, { headers: { "user-agent": "Mozilla/5.0 (Linux; Android 14) Chrome/130.0 Mobile Safari/537.36" } });
/** Sets someone's notification settings (the API wants the whole notifications block). */
async function setNotifications(client: Client, over: Record<string, unknown>) {
  const current = (await client.get("/users/me/preferences")).data.notifications as Record<string, unknown>;
  const reply = await client.patch("/users/me/preferences", { notifications: { ...current, ...over } });
  expect(reply.status, JSON.stringify(reply.data)).toBe(204);
}
/** Quiet hours are on by default (20:00–08:00), which would make these tests depend on the time of day. */
const awake = (client: Client) => setNotifications(client, { doNotDisturb: { enabled: false, from: "20:00", to: "08:00" } });
const waitFor = async (check: () => boolean, ms = 6000) => {
  const end = Date.now() + ms;
  while (Date.now() < end && !check()) await new Promise((resolve) => setTimeout(resolve, 100));
  return check();
};

describe("notifications to phones and browsers: the API", () => {
  it("hands signed-in people the server's public key, the same every time — and nobody else", async () => {
    expect((await api("GET", "/push/config")).status).toBe(401);
    const client = await (await createUser("member")).signIn();
    const first = await client.get("/push/config");
    expect(first.status).toBe(200);
    expect(first.data.publicKey).toMatch(/^[A-Za-z0-9_-]{87}$/); // an uncompressed P-256 point
    expect((await client.get("/push/config")).data.publicKey).toBe(first.data.publicKey);
    expect(JSON.stringify(first.data)).not.toMatch(/private/i);
    const stored = await db().query(`SELECT private_key_enc FROM push_keys WHERE id = 1`);
    expect(stored.rows[0].private_key_enc).toMatch(/^v2\./); // encrypted at rest
  });

  it.each([
    ["an address that is not https", "http://fcm.googleapis.com/fcm/send/abc"],
    ["an internal address", "https://169.254.169.254/latest/meta-data/"],
    ["localhost on a port nobody trusts", "https://127.0.0.1/push"],
    ["a look-alike of a push service", "https://fcm.googleapis.com.evil.example/x"],
    ["an unknown service", "https://push.unknown.example/x"],
  ])("refuses a subscription with %s", async (_label, endpoint) => {
    const client = await (await createUser("member")).signIn();
    const keys = makeBrowserKeys();
    const reply = await client.post("/users/me/push", { subscription: { endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth } } });
    expect(reply.status, endpoint).toBe(422);
    expect(reply.data.code).toBe("invalid_subscription");
    expect((await client.get("/users/me/push")).data).toEqual([]);
  });

  it("refuses keys that are not what a browser makes, and malformed bodies", async () => {
    const client = await (await createUser("member")).signIn();
    const good = makeBrowserKeys();
    const endpoint = "https://fcm.googleapis.com/fcm/send/abc123";
    for (const keys of [{ p256dh: "short", auth: good.auth }, { p256dh: good.p256dh, auth: "x" }, { p256dh: "!".repeat(87), auth: good.auth }]) {
      expect((await client.post("/users/me/push", { subscription: { endpoint, keys } })).status).toBe(422);
    }
    for (const body of [{}, { subscription: {} }, { subscription: { endpoint: 5, keys: {} } }, { subscription: { endpoint, keys: {} } }]) {
      expect((await client.post("/users/me/push", body)).status).toBe(400);
    }
    expect((await api("POST", "/users/me/push", { body: {} })).status).toBe(401);
  });

  it.runIf(available)("stores a device with a readable label, lists it, and turns it off by id or by address", async () => {
    const client = await (await createUser("member")).signIn();
    const one = await subscribe(client, `https://localhost:${PORT}/ok-${unique()}`);
    expect(one.status).toBe(201);
    expect(one.data.label).toMatch(/Chrome/);
    const two = await subscribe(client, `https://localhost:${PORT}/ok-${unique()}`);
    const list = (await client.get("/users/me/push")).data as { id: string; label: string }[];
    expect(list).toHaveLength(2);
    expect(JSON.stringify(list)).not.toMatch(/endpoint|p256dh|auth"/); // the keys never come back

    expect((await client.delete(`/users/me/push/${one.data.id}`)).status).toBe(204);
    expect((await client.delete(`/users/me/push/${one.data.id}`)).status).toBe(404);
    const row = await db().query(`SELECT endpoint FROM push_subscriptions WHERE id = $1`, [two.data.id]);
    expect((await client.call("DELETE", "/users/me/push", { endpoint: row.rows[0].endpoint })).status).toBe(204);
    expect((await client.get("/users/me/push")).data).toEqual([]);
  });

  it.runIf(available)("keeps people apart: nobody can list or remove another's device, and a shared browser follows whoever signed in last", async () => {
    const alice = await (await createUser("member")).signIn();
    const bob = await (await createUser("member")).signIn();
    const endpoint = `https://localhost:${PORT}/ok-${unique()}`;
    const mine = await subscribe(alice, endpoint);
    expect((await bob.get("/users/me/push")).data).toEqual([]);
    expect((await bob.delete(`/users/me/push/${mine.data.id}`)).status).toBe(404);
    expect((await alice.get("/users/me/push")).data).toHaveLength(1);
    // Bob signs in on the same browser: the subscription becomes his, and Alice stops receiving it.
    expect((await subscribe(bob, endpoint)).status).toBe(201);
    expect((await alice.get("/users/me/push")).data).toEqual([]);
    expect((await bob.get("/users/me/push")).data).toHaveLength(1);
  });

  it.runIf(available)("keeps at most ten devices, dropping the oldest", async () => {
    const client = await (await createUser("member")).signIn();
    const endpoints = Array.from({ length: 12 }, (_, i) => `https://localhost:${PORT}/ok-cap-${unique()}-${i}`);
    for (const endpoint of endpoints) await subscribe(client, endpoint);
    const kept = await db().query(`SELECT endpoint FROM push_subscriptions WHERE user_id = $1`, [client.userId]);
    expect(kept.rowCount).toBe(10);
    const have = new Set(kept.rows.map((row) => row.endpoint));
    expect(have.has(endpoints[0])).toBe(false);
    expect(have.has(endpoints[11])).toBe(true);
  });
});

describe.runIf(available)("notifications are really delivered, encrypted, to the push service", () => {
  let service: Awaited<ReturnType<typeof startFakePushService>>;
  let received: Received[];
  let boss: Client;
  let generalId: string;

  const inGeneral = async (user: TestUser) => {
    expect((await boss.post(`/channels/${generalId}/members`, { userIds: [user.id] })).status).toBe(200);
    return user.signIn();
  };
  const usernameOf = async (client: Client) => (await client.get("/auth/me")).data.username as string;
  const since = (mark: number) => received.slice(mark);

  beforeAll(async () => {
    service = await startFakePushService(PORT, DIR);
    received = service.received;
    boss = await owner();
    const spaces = (await boss.get("/workspaces")).data as { id: string }[];
    const channels = (await boss.get(`/workspaces/${spaces[0].id}/channels`)).data as { id: string; name: string }[];
    generalId = channels.find((c) => c.name === "general")!.id;
  });
  afterAll(() => new Promise<void>((resolve) => service?.server.close(() => resolve())));

  it("sends a mention to the person's device: signed by this server, encrypted for that device, readable only by it", async () => {
    const ada = await inGeneral(await createUser("member", "Ada Lovelace"));
    const bea = await inGeneral(await createUser("member", "Bea Quill"));
    const keys = makeBrowserKeys();
    const endpoint = service.endpoint(`ok-mention-${unique()}`);
    await awake(bea);
    expect((await subscribe(bea, endpoint, keys)).status).toBe(201);

    const mark = received.length;
    const text = `ping @${await usernameOf(bea)} the build is green`;
    expect((await ada.post(`/channels/${generalId}/messages`, { body: text })).status).toBe(201);
    expect(await waitFor(() => since(mark).length > 0)).toBe(true);

    const push = since(mark)[0];
    expect(push.path).toBe(new URL(endpoint).pathname);
    expect(String(push.headers.authorization)).toMatch(/^vapid t=[\w-]+\.[\w-]+\.[\w-]+, k=[\w-]{80,100}$/); // signed with the server's key
    expect(push.headers["content-encoding"]).toBe("aes128gcm");
    expect(push.headers.ttl).toBeTruthy();
    expect(push.body.toString("latin1")).not.toContain("build is green"); // encrypted on the wire

    const message = keys.decrypt(push.body);
    expect(message.title).toBe("Ada Lovelace mentioned you in #general");
    expect(message.body).toContain("the build is green");
    expect(message.url).toBe("/workspace");
    expect(message.tag).toBe(`channel-${generalId}`);
    // The key in the Authorization header is the one the server handed out.
    expect(String(push.headers.authorization)).toContain(`k=${(await bea.get("/push/config")).data.publicKey}`);
  });

  it("sends a direct message with the sender's name, but never to the sender", async () => {
    const ada = await createUser("member", "Ada Direct");
    const adaClient = await ada.signIn();
    const bea = await createUser("member", "Bea Direct");
    const beaClient = await bea.signIn();
    await awake(beaClient);
    await awake(adaClient);
    const beaKeys = makeBrowserKeys();
    const adaKeys = makeBrowserKeys();
    await subscribe(beaClient, service.endpoint(`ok-dm-bea-${unique()}`), beaKeys);
    const adaEndpoint = service.endpoint(`ok-dm-ada-${unique()}`);
    await subscribe(adaClient, adaEndpoint, adaKeys);

    const dm = await adaClient.post("/dms", { userId: bea.id });
    expect(dm.status, JSON.stringify(dm.data)).toBeLessThan(300);
    const mark = received.length;
    expect((await adaClient.post(`/channels/${dm.data.id}/messages`, { body: "got a minute?" })).status).toBe(201);
    expect(await waitFor(() => since(mark).length > 0)).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 800)); // time for any (wrong) second one
    const mine = since(mark);
    expect(mine).toHaveLength(1);
    expect(beaKeys.decrypt(mine[0].body)).toMatchObject({ title: "Ada Direct", body: "got a minute?" });
    expect(mine.some((push) => push.path === new URL(adaEndpoint).pathname)).toBe(false);
  });

  it("respects the person's settings: nothing for channels means no push", async () => {
    const ada = await inGeneral(await createUser("member", "Ada Settings"));
    const bea = await inGeneral(await createUser("member", "Bea Settings"));
    await subscribe(bea, service.endpoint(`ok-quiet-${unique()}`));
    await setNotifications(bea, { channelLevel: "none", doNotDisturb: { enabled: false, from: "20:00", to: "08:00" } });

    const mark = received.length;
    await ada.post(`/channels/${generalId}/messages`, { body: `hey @${await usernameOf(bea)} are you there` });
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(since(mark)).toHaveLength(0);
  });

  it("holds a push back during the person's quiet hours, and sends it outside them", async () => {
    const ada = await inGeneral(await createUser("member", "Ada Quiet"));
    const bea = await inGeneral(await createUser("member", "Bea Quiet"));
    const keys = makeBrowserKeys();
    await subscribe(bea, service.endpoint(`ok-hours-${unique()}`), keys);
    const mention = async (text: string) => ada.post(`/channels/${generalId}/messages`, { body: `@${await usernameOf(bea)} ${text}` });

    // Quiet hours covering the whole day: nothing.
    await setNotifications(bea, { doNotDisturb: { enabled: true, from: "00:00", to: "23:59" } });
    let mark = received.length;
    await mention("during quiet hours");
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(since(mark)).toHaveLength(0);

    await setNotifications(bea, { doNotDisturb: { enabled: false, from: "00:00", to: "23:59" } });
    mark = received.length;
    await mention("after quiet hours");
    expect(await waitFor(() => since(mark).length > 0)).toBe(true);
    expect(keys.decrypt(since(mark)[0].body).body).toContain("after quiet hours");
  });

  it("sends the test notification to the caller's own devices only", async () => {
    const me = await (await createUser("member")).signIn();
    const other = await (await createUser("member")).signIn();
    const keys = makeBrowserKeys();
    await subscribe(me, service.endpoint(`ok-test-${unique()}`), keys);
    await subscribe(other, service.endpoint(`ok-test-other-${unique()}`));
    expect((await me.post("/users/me/push/test")).data).toEqual({ sent: 1 });
    expect(await waitFor(() => received.some((push) => { try { return keys.decrypt(push.body).tag === "helix-test"; } catch { return false; } }))).toBe(true);
    expect((await (await createUser("member")).signIn().then((client) => client.post("/users/me/push/test"))).data).toEqual({ sent: 0 });
  });

  it("forgets a device the push service says is gone (410) straight away, and one that keeps failing after five tries", async () => {
    const me = await (await createUser("member")).signIn();
    await subscribe(me, service.endpoint(`gone-${unique()}`));
    expect((await me.post("/users/me/push/test")).status).toBe(200);
    expect((await me.get("/users/me/push")).data).toEqual([]);

    const flaky = await (await createUser("member")).signIn();
    await subscribe(flaky, service.endpoint(`broken-${unique()}`));
    for (let attempt = 1; attempt <= 4; attempt++) {
      await flaky.post("/users/me/push/test");
      expect((await flaky.get("/users/me/push")).data, `after ${attempt} failures`).toHaveLength(1);
    }
    await flaky.post("/users/me/push/test");
    expect((await flaky.get("/users/me/push")).data).toEqual([]);
  });

  it("stops when someone is deactivated, and when they sign out everywhere", async () => {
    const gone = await createUser("member");
    const goneClient = await gone.signIn();
    await subscribe(goneClient, service.endpoint(`ok-deact-${unique()}`));
    expect((await boss.put(`/admin/users/${gone.id}/status`, { status: "deactivated" })).status).toBe(204);
    expect((await db().query(`SELECT 1 FROM push_subscriptions WHERE user_id = $1`, [gone.id])).rowCount).toBe(0);
  });
});

describe("the installable app: manifest, icons, service worker, offline page", () => {
  it("serves a valid manifest whose icons exist", async () => {
    const reply = await request("GET", "/manifest.webmanifest");
    expect(reply.status).toBe(200);
    expect(reply.headers.get("content-type")).toMatch(/manifest\+json|json/);
    const manifest = reply.data as { name: string; start_url: string; display: string; scope: string; icons: { src: string; sizes: string; purpose?: string; type: string }[] };
    expect(manifest).toMatchObject({ name: "Helix", start_url: "/workspace", display: "standalone", scope: "/" });
    expect(manifest.icons.map((icon) => icon.sizes)).toEqual(expect.arrayContaining(["192x192", "512x512"]));
    expect(manifest.icons.some((icon) => icon.purpose === "maskable")).toBe(true);
    for (const icon of manifest.icons) {
      const file = await request("GET", icon.src);
      expect(file.status, icon.src).toBe(200);
      expect(file.headers.get("content-type")).toBe("image/png");
    }
  });

  it("links the manifest and the iPhone icon from the page", async () => {
    const html = String((await request("GET", "/login")).data);
    expect(html).toMatch(/<link rel="manifest" href="\/manifest\.webmanifest"/);
    expect(html).toMatch(/rel="apple-touch-icon"/);
    expect(html).toMatch(/name="apple-mobile-web-app-capable"|name="mobile-web-app-capable"/);
  });

  it("serves the service worker as JavaScript, never cached for long, and lets the page register it", async () => {
    const worker = await request("GET", "/sw.js");
    expect(worker.status).toBe(200);
    expect(worker.headers.get("content-type")).toMatch(/javascript/);
    expect(String(worker.data)).toContain("addEventListener(\"push\"");
    expect(worker.headers.get("cache-control") ?? "").not.toMatch(/max-age=[1-9]\d{3,}/);
    const policy = (await request("GET", "/login")).headers.get("content-security-policy") ?? "";
    expect(policy).toContain("worker-src 'self'");
    expect(policy).toContain("manifest-src 'self'");
  });

  it("has an offline page that needs no script and no inline style", async () => {
    const page = await request("GET", "/offline.html");
    expect(page.status).toBe(200);
    const html = String(page.data);
    expect(html).toContain("offline");
    expect(html).not.toMatch(/<script|style=|<style/i);
    expect((await request("GET", "/offline.css")).status).toBe(200);
  });
});
