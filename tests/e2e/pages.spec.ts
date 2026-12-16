import { expect, test } from "@playwright/test";
import { makePerson, newPerson, noHorizontalScroll, OWNER, cleanUp, signInUi } from "./helpers";

cleanUp();

// Every screen an administrator can reach, loaded in a real browser. Each must draw something, throw nothing,
// fail no request and trip no Content-Security-Policy rule — the class of fault only a browser sees (a request
// made with a missing id, a blocked inline style, a script error on one page).
const OWNER_PAGES = [
  "/workspace",
  "/settings", "/settings/account", "/settings/profile", "/settings/preferences", "/settings/notifications", "/settings/appearance",
  "/admin", "/admin/users", "/admin/roles", "/admin/permissions", "/admin/channels", "/admin/teams", "/admin/authentication",
  "/admin/integrations", "/admin/notifications", "/admin/storage", "/admin/system", "/admin/audit-log",
];

test.describe("every page", () => {
  test("loads cleanly for an administrator", async ({ browser }) => {
    test.setTimeout(180_000);
    const { page, watch } = await newPerson(browser);
    await signInUi(page, OWNER.email, OWNER.password);
    for (const path of OWNER_PAGES) {
      const before = watch.problems().length;
      await page.goto(path);
      await expect(page.locator("main, [role=main], body").first()).toBeVisible();
      await page.waitForLoadState("networkidle").catch(() => undefined);
      await page.waitForTimeout(400);
      expect(await page.locator("body").innerText(), `${path} drew nothing`).not.toBe("");
      expect(await page.locator("body").innerText(), `${path} shows an error page`).not.toMatch(/Application error|This page could not be found|Something went wrong/i);
      expect(watch.problems().slice(before), path).toEqual([]);
      await noHorizontalScroll(page);
    }
  });

  test("loads cleanly for an ordinary member (the pages they may see)", async ({ browser }) => {
    const person = await makePerson();
    const { page, watch } = await newPerson(browser);
    await signInUi(page, person.email, person.password);
    for (const path of ["/workspace", "/settings", "/settings/account", "/settings/profile", "/settings/preferences", "/settings/notifications", "/settings/appearance"]) {
      const before = watch.problems().length;
      await page.goto(path);
      await page.waitForLoadState("networkidle").catch(() => undefined);
      await page.waitForTimeout(400);
      expect(watch.problems().slice(before), path).toEqual([]);
    }
  });

  test("the public pages load cleanly", async ({ browser }) => {
    const { page, watch } = await newPerson(browser);
    for (const path of ["/login", "/forgot-password", "/offline.html"]) {
      await page.goto(path);
      await page.waitForLoadState("networkidle").catch(() => undefined);
      expect(await page.locator("body").innerText(), path).not.toBe("");
    }
    watch.expectNone();
  });

  test("an address that does not exist gets a proper not-found page, not a blank screen", async ({ browser }) => {
    const { page } = await newPerson(browser);
    const response = await page.goto("/this-page-does-not-exist");
    expect(response?.status()).toBe(404);
    expect((await page.locator("body").innerText()).length).toBeGreaterThan(0);
  });
});
