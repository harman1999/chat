import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BASE_URL, createUser, db, unique, type Client } from "./helpers";
import { EICAR } from "./fake-clamd";

/**
 * Link previews: the server reads a linked page's title and description. A small web server on this machine
 * stands in for "the internet" (the test stack allows private addresses; the guard that refuses them in
 * production is tested with the other outbound calls).
 */

let server: Server;
let base = "";
const hits: Record<string, number> = {};
// A real 1×1 PNG.
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==", "base64");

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
    const card = (image: string) => html(page("With picture", `<meta property="og:image" content="${image}">`));
    const asImage = (data: Buffer | string, type = "image/png") => {
      response.writeHead(200, { "Content-Type": type });
      response.end(data);
    };
    if (path === "/pic-page") return card("/pic.png");
    if (path === "/pic.png") return asImage(PNG);
    if (path === "/svg-page") return card("/pic.svg");
    if (path === "/pic.svg") return asImage('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>', "image/svg+xml");
    if (path === "/lying-page") return card("/lying.png");
    if (path === "/lying.png") return asImage("<html><script>alert(1)</script></html>"); // says PNG, is not
    if (path === "/big-page") return card("/big.png");
    if (path === "/big.png") return asImage(Buffer.concat([PNG, Buffer.alloc(600 * 1024)]));
    if (path === "/virus-page") return card("/virus.png");
    if (path === "/virus.png") return asImage(Buffer.concat([PNG, Buffer.from(EICAR)]));
    if (path === "/gone-page") return card("/nothing.png");
    if (path === "/file-page") return card("/to-file-image");
    if (path === "/to-file-image") {
      response.writeHead(302, { Location: "file:///etc/passwd" });
      return response.end();
    }
    if (path === "/moved-page") return card("/moved.png");
    if (path === "/moved.png") {
      response.writeHead(301, { Location: "/pic.png" });
      return response.end();
    }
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
      { url: `${base}/article`, title: "The Article & More", description: "What it is about.", siteName: "Example Site", image: null },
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

describe("the picture on a link card", () => {
  const pictureOf = async (client: Client, message: string) => {
    const reply = await client.get(`/messages/${message}/link-previews`);
    return (reply.data.items as { title: string; image: string | null }[])[0];
  };
  // A plain fetch with the session cookie: the shared client reads replies as text, which would garble the bytes.
  const fetchImage = (path: string, who: Client) =>
    fetch(`${BASE_URL}${path.startsWith("/api/") ? path : `/api/v1${path}`}`, { headers: { cookie: who.cookie, "x-forwarded-for": who.ip } });

  it("is fetched by the server, kept, and served from this app — and the site is asked only once", async () => {
    const { say, client } = await setup("Lp Img One");
    const message = await say(`${base}/pic-page`);
    const card = await pictureOf(client, message);
    expect(card.title).toBe("With picture");
    expect(card.image).toBe(`/api/v1/messages/${message}/link-previews/0/image`); // this app's address, not the site's
    const served = await fetchImage(card.image!, client);
    expect(served.status).toBe(200);
    expect(served.headers.get("content-type")).toBe("image/png");
    expect(served.headers.get("x-content-type-options")).toBe("nosniff");
    expect(served.headers.get("content-security-policy")).toContain("default-src 'none'");
    expect(Buffer.from(await served.arrayBuffer()).equals(PNG)).toBe(true);
    const before = hits["/pic.png"];
    await pictureOf(client, message);
    await fetchImage(card.image!, client);
    expect(hits["/pic.png"]).toBe(before);
    expect(before).toBe(1);
  });

  it("follows a redirect to the picture, but gives the card no picture for anything doubtful", async () => {
    const { say, client } = await setup("Lp Img Two");
    expect((await pictureOf(client, await say(`${base}/moved-page`))).image).not.toBeNull();
    for (const bad of ["svg-page", "lying-page", "big-page", "virus-page", "gone-page", "file-page"]) {
      const card = await pictureOf(client, await say(`${base}/${bad}`));
      expect(card.title, bad).toBe("With picture"); // the card itself is fine
      expect(card.image, bad).toBeNull(); // the picture is not
    }
  });

  it("is for people who can read the message, and stops when the author removes the cards", async () => {
    const { say, client } = await setup("Lp Img Three");
    const outsider = await (await createUser("member", "Lp Img Outsider")).signIn();
    const message = await say(`${base}/pic-page`);
    const card = await pictureOf(client, message);
    expect((await fetchImage(card.image!, outsider)).status).toBe(404);
    for (const index of ["1", "3", "-1", "x"]) {
      expect((await fetchImage(`/messages/${message}/link-previews/${index}/image`, client)).status, index).toBe(404);
    }
    expect((await fetchImage(card.image!, client)).status).toBe(200);
    await client.put(`/messages/${message}/link-previews`, { hidden: true });
    expect((await fetchImage(card.image!, client)).status).toBe(404);
  });
});
