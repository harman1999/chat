import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { expect, test } from "@playwright/test";

/**
 * The launcher page of a multi-server phone app (mobile/launcher.html + launcher.mjs), built the way the real build builds it
 * (`HELIX_ALLOWED_HOSTS=… node mobile/write-config.mjs`) and opened in Chromium. The servers themselves are stand-ins: every
 * request to them is answered by the test, so nothing leaves this machine and no account is involved.
 */

const ACME = "https://chat.acme.example.test";
const BETA = "https://chat.beta.example.test";
let www = "";
let server: Server;
let origin = "";

function build(env: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), "helix-launcher-"));
  execFileSync("node", [join(process.cwd(), "mobile/write-config.mjs")], { cwd: dir, env: { ...process.env, ...env }, stdio: "pipe" });
  return join(dir, "www");
}
const TYPES: Record<string, string> = { ".html": "text/html", ".mjs": "text/javascript", ".js": "text/javascript" };

test.beforeAll(async () => {
  www = build({ HELIX_ALLOWED_HOSTS: "*.example.test", HELIX_URL: ACME });
  server = createServer((request, response) => {
    const path = new URL(request.url ?? "/", "http://x").pathname;
    try {
      const file = path === "/" ? "index.html" : path.slice(1);
      if (file.includes("..")) throw new Error("no");
      response.writeHead(200, { "content-type": TYPES[extname(file)] ?? "text/plain" });
      response.end(readFileSync(join(www, file)));
    } catch { response.writeHead(404); response.end(); }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
test.afterAll(() => { server.close(); });

/** The stand-in servers: a page that says whose it is. */
async function standIns(page: import("@playwright/test").Page) {
  const opened: string[] = [];
  await page.route(/^https:\/\/chat\.[a-z]+\.example\.test\//, (route) => {
    const host = new URL(route.request().url()).host;
    opened.push(host);
    return route.fulfill({ contentType: "text/html", body: `<title>${host}</title><h1 id="who">${host}</h1>` });
  });
  return opened;
}

test.describe("multi-server phone app launcher", () => {
  test("opens the server the build was made for, with no question, and remembers the choice", async ({ page }) => {
    const opened = await standIns(page);
    await page.goto(origin + "/");
    await expect(page.locator("#who")).toHaveText("chat.acme.example.test");
    expect(opened).toContain("chat.acme.example.test");
  });

  test("shows the logo while it connects, and never flashes the server list or the Add form", async ({ page }) => {
    await standIns(page);
    // The list must not be visible at any moment before the server opens, so watch for it from the first paint. Reports go straight to
    // the test (the page itself is replaced when the server opens, and takes its own notes with it).
    const seen: string[] = [];
    await page.exposeFunction("reportVisible", (what: string) => { seen.push(what); });
    await page.addInitScript(() => {
      const look = () => {
        const picker = document.getElementById("picker");
        if (picker && !picker.hidden) (window as unknown as { reportVisible(what: string): void }).reportVisible("picker");
      };
      new MutationObserver(look).observe(document, { subtree: true, attributes: true, childList: true });
    });
    await page.goto(origin + "/", { waitUntil: "commit" });
    await expect(page.locator("#who")).toHaveText("chat.acme.example.test");
    expect(seen).toEqual([]);
  });

  test("a server that does not answer shows the list with a message, and tapping it tries again", async ({ page }) => {
    let up = false;
    await page.route(/^https:\/\/chat\.[a-z]+\.example\.test\//, (route) => {
      if (!up) return route.abort("connectionrefused");
      return route.fulfill({ contentType: "text/html", body: `<h1 id="who">up</h1>` });
    });
    await page.goto(origin + "/");
    await expect(page.locator("#notice")).toContainText("Could not reach chat.acme.example.test");
    await expect(page.locator("#picker")).toBeVisible();
    await expect(page.locator("#splash")).toBeHidden();
    up = true;
    await page.locator("#servers .server").first().click();
    await expect(page.locator("#who")).toHaveText("up");
  });

  test("lists the servers, adds one (without typing https://), opens it, and opens it again next time", async ({ page }) => {
    const opened = await standIns(page);
    await page.goto(origin + "/?choose=1");
    await expect(page.locator("#servers .server")).toHaveCount(1);
    await expect(page.locator("#servers .server").first()).toContainText("chat.acme.example.test");
    await page.locator("#address").fill("chat.beta.example.test");
    await page.getByRole("button", { name: "Add and open" }).click();
    await expect(page.locator("#who")).toHaveText("chat.beta.example.test");

    // next start: straight to the one used last
    await page.goto(origin + "/");
    await expect(page.locator("#who")).toHaveText("chat.beta.example.test");
    // "Switch server" in the app comes back here and shows both
    await page.goto(origin + "/?choose=1");
    await expect(page.locator("#servers .server")).toHaveCount(2);
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem("helix.servers") ?? "{}"))).toEqual({ servers: [ACME, BETA], last: BETA });
    expect(opened).toContain("chat.beta.example.test");
  });

  test("refuses an address that is not https or not on the allowed list, and opens nothing", async ({ page }) => {
    const opened = await standIns(page);
    await page.goto(origin + "/?choose=1");
    const before = opened.length;
    for (const [typed, message] of [
      ["http://chat.acme.example.test", /https:\/\//],
      ["https://user:pw@chat.acme.example.test", /https:\/\//],
      ["javascript:alert(1)", /https:\/\//],
      ["https://evil.example.net", /built to open servers on: \*\.example\.test/],
      ["chat.acme.example.test.evil.net", /built to open servers on/],
    ] as const) {
      await page.locator("#address").fill(typed);
      await page.getByRole("button", { name: "Add and open" }).click();
      await expect(page.locator("#error"), typed).toHaveText(message);
      await expect(page).toHaveURL(origin + "/?choose=1");
    }
    expect(opened.length).toBe(before);
    expect((await page.evaluate(() => JSON.parse(localStorage.getItem("helix.servers") ?? "{}"))).servers ?? []).not.toContain("https://evil.example.net");
  });

  test("removes a server from the list (only the list), after asking", async ({ page }) => {
    await standIns(page);
    await page.goto(origin + "/?choose=1");
    await page.locator("#address").fill("chat.beta.example.test");
    await page.getByRole("button", { name: "Add and open" }).click();
    await expect(page.locator("#who")).toHaveText("chat.beta.example.test");
    await page.goto(origin + "/?choose=1");
    await expect(page.locator("#servers .server")).toHaveCount(2);
    page.once("dialog", (dialog) => dialog.dismiss());
    await page.getByRole("button", { name: "Remove chat.beta.example.test" }).click();
    await expect(page.locator("#servers .server")).toHaveCount(2);
    page.once("dialog", (dialog) => dialog.accept());
    await page.getByRole("button", { name: "Remove chat.beta.example.test" }).click();
    await expect(page.locator("#servers .server")).toHaveCount(1);
    await page.reload();
    await expect(page.locator("#servers .server")).toHaveCount(1);
  });

  test("with no server at all it asks, and says which servers the app may open", async ({ page }) => {
    const dir = build({ HELIX_ALLOWED_HOSTS: "*.example.test, chat.other.org" });
    const alone = createServer((request, response) => {
      const file = new URL(request.url ?? "/", "http://x").pathname.slice(1) || "index.html";
      try { response.writeHead(200, { "content-type": TYPES[extname(file)] ?? "text/plain" }); response.end(readFileSync(join(dir, file))); } catch { response.writeHead(404); response.end(); }
    });
    await new Promise<void>((resolve) => alone.listen(0, "127.0.0.1", resolve));
    try {
      await page.goto(`http://127.0.0.1:${(alone.address() as { port: number }).port}/`);
      await expect(page.locator("#empty")).toBeVisible();
      await expect(page.locator("#allowed")).toHaveText("*.example.test, chat.other.org");
    } finally { alone.close(); }
  });

  test("a build that allows any server says so", async ({ page }) => {
    const dir = build({ HELIX_ALLOWED_HOSTS: "*" });
    const anyServer = createServer((request, response) => {
      const file = new URL(request.url ?? "/", "http://x").pathname.slice(1) || "index.html";
      try { response.writeHead(200, { "content-type": TYPES[extname(file)] ?? "text/plain" }); response.end(readFileSync(join(dir, file))); } catch { response.writeHead(404); response.end(); }
    });
    await new Promise<void>((resolve) => anyServer.listen(0, "127.0.0.1", resolve));
    try {
      await page.goto(`http://127.0.0.1:${(anyServer.address() as { port: number }).port}/`);
      await expect(page.locator("#allowed")).toHaveText("any server");
    } finally { anyServer.close(); }
  });
});
