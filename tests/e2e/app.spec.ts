import { expect, test } from "@playwright/test";
import { makePerson, newPerson, noHorizontalScroll, cleanUp, send, signInUi, unique, messageWith } from "./helpers";

cleanUp();

test.describe("the installable app", () => {
  test("publishes a manifest with real icons, and registers its service worker", async ({ browser }) => {
    const { page } = await newPerson(browser);
    await page.goto("/login");
    const href = await page.locator('link[rel="manifest"]').getAttribute("href");
    expect(href).toBeTruthy();
    const manifest = await (await page.request.get(href!)).json();
    expect(manifest.name).toBeTruthy();
    expect(manifest.display).toMatch(/standalone|fullscreen|minimal-ui/);
    expect(manifest.start_url).toBeTruthy();
    const sizes = (manifest.icons as { src: string; sizes: string }[]).map((icon) => icon.sizes);
    expect(sizes).toEqual(expect.arrayContaining(["192x192", "512x512"]));
    for (const icon of manifest.icons as { src: string }[]) {
      const reply = await page.request.get(icon.src);
      expect(reply.status(), icon.src).toBe(200);
      expect(reply.headers()["content-type"], icon.src).toMatch(/image\//);
    }
    const registered = await page.evaluate(async () => {
      const registration = await navigator.serviceWorker.ready;
      return Boolean(registration.active);
    });
    expect(registered).toBe(true);
  });

  test("with no network, opening the app shows the friendly offline page, and it comes back online", async ({ browser }) => {
    const { page, context } = await newPerson(browser);
    await page.goto("/login");
    await page.evaluate(() => navigator.serviceWorker.ready);
    // The worker must control this page before it can answer for it.
    await page.reload();
    await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
    await context.setOffline(true);
    await page.goto("/login").catch(() => undefined);
    await expect(page.locator("body")).toContainText(/offline/i);
    await context.setOffline(false);
    await page.goto("/login");
    await expect(page.getByRole("heading", { name: "Sign in to Helix" })).toBeVisible();
  });
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 800 }, hasTouch: true, isMobile: true });

  test("the sign-in page fits the screen", async ({ browser }) => {
    const { page } = await newPerson(browser, { viewport: { width: 390, height: 800 }, hasTouch: true, isMobile: true });
    await page.goto("/login");
    await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
    await noHorizontalScroll(page);
  });

  test("opening the app makes one request for its opening data, not eight", async ({ browser }) => {
    const person = await makePerson();
    const { page } = await newPerson(browser);
    await signInUi(page, person.email, person.password);
    const asked: string[] = [];
    page.on("request", (request) => {
      const path = new URL(request.url()).pathname;
      if (path.startsWith("/api/v1/")) asked.push(`${request.method()} ${path.slice(7)}`);
    });
    await page.reload();
    await expect(page.getByPlaceholder("Type a message...")).toBeVisible();
    await page.waitForTimeout(1500);
    expect(asked.filter((entry) => entry === "GET /bootstrap")).toHaveLength(1);
    // Up to the channel's messages is the opening. (Later the person's own "came online" event makes the app refresh the
    // people list and a few others: that is a refresh, not part of opening.)
    const opening = asked.slice(0, asked.findIndex((entry) => /^GET \/channels\/[^/]+\/messages/.test(entry)) + 1);
    expect(opening.length).toBeGreaterThan(2);
    for (const separate of ["GET /users", "GET /teams", "GET /notifications", "GET /workspaces", "GET /threads/inbox", "GET /users/me/preferences", "GET /auth/me"]) {
      expect(opening, `${separate} should come inside the opening request`).not.toContain(separate);
    }
  });

  test("signing in, reading and sending a message work, and nothing scrolls sideways", async ({ browser }) => {
    const person = await makePerson();
    const { page, watch } = await newPerson(browser, { viewport: { width: 390, height: 800 }, hasTouch: true, isMobile: true });
    await signInUi(page, person.email, person.password);
    await noHorizontalScroll(page);
    const text = unique("phone");
    await send(page, text);
    await expect(messageWith(page, text)).toBeVisible();
    await noHorizontalScroll(page);
    // The composer stays on screen, reachable with a thumb.
    const box = await page.getByPlaceholder("Type a message...").boundingBox();
    expect(box && box.y + box.height <= 800 && box.x >= 0 && box.x + box.width <= 390).toBe(true);
    watch.expectNone();
  });
});
