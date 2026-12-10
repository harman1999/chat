import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createUser, db, unique, type Client } from "./helpers";

/**
 * Link previews: the server reads a linked page's title and description. A small web server on this machine
 * stands in for "the internet" (the test stack allows private addresses; the guard that refuses them in
 * production is tested with the other outbound calls).
 */

let server: Server;
let base = "";
const hits: Record<string, number> = {};

const page = (title: string, extra = "") => `<!doctype html><html><head><title>${title}</title>${extra}</head><body>hi</body></html>`;

beforeAll(async () => {
  server = createServer((request, response) => {
    const path = (request.url ?? "/").split("?")[0];
    hits[path] = (hits[path] ?? 0) + 1;
    const html = (body: string, status = 200) => {
      response.writeHead(status, { "Content-Type": "text/html; charset=utf-8" });
      response.end(body);
    };
    if (path === "/article") return html(page("Plain title", `<meta property="og:title" content="The Article &amp; More"><meta property="og:description" content="What it is about."><meta property="og:site_name" content="Example Site"><meta property="og:url" content="https://evil.example/phish">`));
    if (path === "/a") return html(page("Page A"));
    if (path === "/b") return html(page("Page B"));
    if (path === "/c") return html(page("Page C"));
    if (path === "/d") return html(page("Page D"));
    if (path === "/moved") {
      response.writeHead(301, { Location: "/article" });
      return response.end();
    }
    if (path === "/loop") {
      response.writeHead(302, { Location: "/loop" });
      return response.end();
    }
    if (path === "/to-file") {
      response.writeHead(302, { Location: "file:///etc/passwd" });
      return response.end();
    }
    if (path === "/json") {
      response.writeHead(200, { "Content-Type": "application/json" });
      return response.end('{"title":"not html"}');
    }
    if (path === "/missing") return html("not here", 404);
    if (path === "/huge") return html(`<title>Huge page</title>${"x".repeat(2 * 1024 * 1024)}`);
    if (path === "/notitle") return html("<html><body>no title here</body></html>");
    response.writeHead(404);
    response.end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

async function setup(name: string) {
  const user = await createUser("member", name);
  const client = await user.signIn();
  const channelId = (await client.post("/channels", { name: unique("lp"), kind: "private", memberIds: [] })).data.id as string;
  const say = async (body: string) => (await client.post(`/channels/${channelId}/messages`, { body })).data.id as string;
  const previews = async (messageId: string, who: Client = client) => {
    const reply = await who.get(`/messages/${messageId}/link-previews`);
    expect(reply.status, JSON.stringify(reply.data)).toBe(200);
    return reply.data.items as { url: string; title: string; description: string; siteName: string }[];
  };
  return { user, client, channelId, say, previews };
}

describe("a message's link previews", () => {
  it("show the page's own title, description and site — under the link the message actually has", async () => {
    const { say, previews } = await setup("Lp One");
    const message = await say(`worth reading: ${base}/article`);
    expect(await previews(message)).toEqual([
      { url: `${base}/article`, title: "The Article & More", description: "What it is about.", siteName: "Example Site" },
    ]); // not the og:url the page claims for itself
  });

  it("follow redirects (each one checked), but give up on loops, other schemes and anything that is not a page", async () => {
    const { say, previews } = await setup("Lp Two");
    expect((await previews(await say(`${base}/moved`)))[0]?.title).toBe("The Article & More");
    for (const bad of ["/loop", "/to-file", "/json", "/missing", "/notitle", "/nothing-here"]) {
      expect(await previews(await say(`${base}${bad}`)), bad).toEqual([]);
    }
  });

  it("read only the start of a very large page", async () => {
    const { say, previews } = await setup("Lp Three");
    expect(await previews(await say(`${base}/huge`))).toEqual([]); // over the cap: not trusted, rather than half-read
  });

  it("are limited to the first three links, and only for people who can read the message", async () => {
    const { say, previews, client } = await setup("Lp Four");
    const message = await say(`${base}/a ${base}/b ${base}/c ${base}/d`);
    expect((await previews(message)).map((p) => p.title)).toEqual(["Page A", "Page B", "Page C"]);
    const outsider = await (await createUser("member", "Lp Outsider")).signIn();
    const refused = await outsider.get(`/messages/${message}/link-previews`);
    expect(refused.status).toBe(404);
    expect((await outsider.get(`/messages/m_does-not-exist/link-previews`)).status).toBe(404);
    expect((await client.get(`/messages/${message}/link-previews`)).status).toBe(200);
  });

  it("are fetched once and shared, so a busy channel does not mean a busy website", async () => {
    const { say, previews, user } = await setup("Lp Five");
    const url = `${base}/article?v=${unique("cache")}`;
    const first = await say(url);
    const second = await say(`again: ${url}`);
    await previews(first);
    const before = hits["/article"] ?? 0;
    await previews(second);
    await previews(first);
    expect(hits["/article"] ?? 0).toBe(before); // from the cache
    expect((await db().query(`SELECT found FROM link_previews WHERE url = $1`, [new URL(url).toString()])).rows[0].found).toBe(true);
    expect(user.id).toBeTruthy();
  });

  it("remember that there was nothing to show, for a while", async () => {
    const { say, previews } = await setup("Lp Six");
    const url = `${base}/missing?v=${unique("miss")}`;
    await previews(await say(url));
    const before = hits["/missing"] ?? 0;
    await previews(await say(url));
    expect(hits["/missing"] ?? 0).toBe(before);
    expect((await db().query(`SELECT found FROM link_previews WHERE url = $1`, [new URL(url).toString()])).rows[0].found).toBe(false);
  });

  it("never fetch an address that is not in the message — the request carries none", async () => {
    const { say, previews, client } = await setup("Lp Seven");
    const message = await say("no links in this one");
    expect(await previews(message)).toEqual([]);
    const before = Object.values(hits).reduce((a, b) => a + b, 0);
    const odd = await client.get(`/messages/${message}/link-previews?url=${encodeURIComponent(`${base}/article`)}`);
    expect(odd.data.items).toEqual([]);
    expect(Object.values(hits).reduce((a, b) => a + b, 0)).toBe(before);
  });
});

describe("removing the link cards from a message", () => {
  it("the author can remove them (for everyone, and nothing is fetched afterwards) and bring them back", async () => {
    const { say, previews, client, channelId, user } = await setup("Lp Hide");
    const reader = await createUser("member", "Lp Hide Reader");
    await client.post(`/channels/${channelId}/members`, { userIds: [reader.id] });
    const readerClient = await reader.signIn();
    const message = await say(`worth reading: ${base}/article`);
    expect(await previews(message, readerClient)).toHaveLength(1);

    expect((await client.put(`/messages/${message}/link-previews`, { hidden: true })).status).toBe(204);
    expect(await previews(message)).toEqual([]);
    expect(await previews(message, readerClient)).toEqual([]);
    const before = hits["/article"];
    await previews(message, readerClient);
    expect(hits["/article"]).toBe(before); // nothing is asked of the site while they are hidden

    expect((await client.put(`/messages/${message}/link-previews`, { hidden: false })).status).toBe(204);
    expect(await previews(message, readerClient)).toHaveLength(1);
    void user;
  });

  it("is only for the person who wrote the message — not another reader, an outsider or a made-up request", async () => {
    const { say, previews, client, channelId } = await setup("Lp Hide Rules");
    const reader = await createUser("member", "Lp Rules Reader");
    await client.post(`/channels/${channelId}/members`, { userIds: [reader.id] });
    const readerClient = await reader.signIn();
    const outsider = await (await createUser("member", "Lp Rules Outsider")).signIn();
    const message = await say(`${base}/article`);

    expect((await readerClient.put(`/messages/${message}/link-previews`, { hidden: true })).status).toBe(403);
    expect((await outsider.put(`/messages/${message}/link-previews`, { hidden: true })).status).toBe(404);
    expect((await client.put(`/messages/${message}/link-previews`, { hidden: "yes" })).status).toBe(400);
    expect((await client.put(`/messages/${message}/link-previews`, {})).status).toBe(400);
    expect(await previews(message)).toHaveLength(1); // none of those changed anything
    expect((await db().query(`SELECT link_previews_hidden FROM messages WHERE id = $1`, [message])).rows[0].link_previews_hidden).toBe(false);
  });
});
