import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { BASE_URL, cache, createUser, owner, type Client } from "./helpers";

/**
 * Uploads are held whole in memory, so how many run at once is capped: per person, and in total by size. The uploads here are kept
 * "in flight" by sending the first bytes and then holding the request body open.
 */

interface Held { done: Promise<number>; finish: () => void }

async function ticket(client: Client, sizeBytes: number): Promise<string> {
  const made = await client.post("/files/upload-ticket", { fileName: "held.bin", mimeType: "application/octet-stream", sizeBytes });
  expect(made.status, JSON.stringify(made.data)).toBe(200);
  return made.data.uploadUrl as string;
}

/** Starts an upload and leaves it open until `finish()`: the server is receiving it, so it holds a place. */
function hold(client: Client, url: string): Held {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
      c.enqueue(new Uint8Array(16));
    },
  });
  const done = fetch(`${BASE_URL}${url}`, {
    method: "PUT",
    headers: { cookie: client.cookie, origin: BASE_URL, "x-forwarded-for": client.ip, "content-type": "application/octet-stream" },
    body,
    duplex: "half",
  } as RequestInit).then((response) => response.status);
  let closed = false;
  return { done, finish: () => { if (!closed) { closed = true; controller.close(); } } };
}

async function waitForPlaces(key: string, count: number) {
  const until = Date.now() + 15_000;
  while (Date.now() < until) {
    if ((await cache().zcard(key)) === count) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`expected ${count} uploads in flight under ${key}, saw ${await cache().zcard(key)}`);
}

const refusedStatus = async (client: Client, url: string) => {
  const held = hold(client, url);
  // a refusal answers at once, without waiting for the body
  const first = await Promise.race([held.done, new Promise<null>((resolve) => setTimeout(() => resolve(null), 2500))]);
  if (first === null) held.finish();
  return { status: first, held };
};

describe("the cap on uploads in flight", () => {
  const open: Held[] = [];
  const clearAll = async () => {
    const settling = open.splice(0);
    for (const held of settling) held.finish();
    await Promise.allSettled(settling.map((held) => held.done));
    const keys = await cache().keys("inflight:upload:*");
    if (keys.length) await cache().del(...keys);
  };
  // each test starts with nothing in flight: the total is shared by everyone, so another test's open uploads would count
  beforeEach(clearAll);
  afterAll(clearAll);

  it("lets one person run three at once and refuses the fourth, then admits it when one ends", async () => {
    const user = await createUser("member");
    const client = await user.signIn();
    const urls = await Promise.all([1, 2, 3, 4].map(() => ticket(client, 1000)));
    const three = urls.slice(0, 3).map((url) => hold(client, url));
    open.push(...three);
    await waitForPlaces(`inflight:upload:user:${user.id}`, 3);

    const fourth = await refusedStatus(client, urls[3]);
    expect(fourth.status).toBe(429);
    open.push(fourth.held);

    // one finishes: the place is given back, and a new upload gets in
    three[0].finish();
    expect(await three[0].done).toBe(204);
    await waitForPlaces(`inflight:upload:user:${user.id}`, 2);
    const again = await ticket(client, 1000);
    const next = hold(client, again);
    open.push(next);
    next.finish();
    expect(await next.done).toBe(204);
  });

  it("says why, and when to try again", async () => {
    const user = await createUser("member");
    const client = await user.signIn();
    const urls = await Promise.all([1, 2, 3, 4].map(() => ticket(client, 1000)));
    open.push(...urls.slice(0, 3).map((url) => hold(client, url)));
    await waitForPlaces(`inflight:upload:user:${user.id}`, 3);
    const response = await fetch(`${BASE_URL}${urls[3]}`, {
      method: "PUT",
      headers: { cookie: client.cookie, origin: BASE_URL, "x-forwarded-for": client.ip, "content-type": "application/octet-stream" },
      body: new Uint8Array(16),
    });
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("5");
    expect(((await response.json()) as { code: string }).code).toBe("too_many_uploads");
  });

  it("limits the total size being received across people, so a few big files cannot run the host out of memory", async () => {
    const boss = await owner();
    const before = (await boss.get("/admin/settings")).data.maxUploadMb as number;
    try {
      expect((await boss.patch("/admin/settings", { maxUploadMb: 100 })).status).toBeLessThan(300);
      const clients = await Promise.all([1, 2, 3, 4].map(async () => (await createUser("member")).signIn()));
      const big = 100 * 1024 * 1024;
      // 3 x 100 MB declared: the 300 MB budget is full
      const starters = await Promise.all(clients.slice(0, 3).map((client) => ticket(client, big)));
      clients.slice(0, 3).forEach((client, i) => open.push(hold(client, starters[i])));
      await waitForPlaces("inflight:upload:all", 3);
      // a fourth person, holding nothing, is told to wait: the budget is spent
      const refused = await refusedStatus(clients[3], await ticket(clients[3], big));
      open.push(refused.held);
      expect(refused.status).toBe(429);
      // a small file still fits? No: the budget is exactly full, so wait for room, then a small one gets in
      for (const held of open) held.finish();
      await waitForPlaces("inflight:upload:all", 0);
      const small = hold(clients[3], await ticket(clients[3], 1000));
      small.finish();
      expect(await small.done).toBe(204);
    } finally {
      await boss.patch("/admin/settings", { maxUploadMb: before ?? 50 });
    }
  });
});
