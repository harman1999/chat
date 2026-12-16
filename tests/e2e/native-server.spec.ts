import { expect, test } from "@playwright/test";
import { cleanUp, makePerson, newPerson, signInUi } from "./helpers";

cleanUp();

/**
 * Settings → Preferences inside the phone app: which server it is, and (when the app holds several) a way back to its launcher.
 * The app is imitated the way the real shell shows itself: a `Capacitor` object on the page and, for a multi-server build,
 * "HelixLauncher/1" in the browser identity.
 */
const fakeNative = (platform: "android" | "ios") => `window.Capacitor = { isNativePlatform: () => true, getPlatform: () => ${JSON.stringify(platform)} };`;

test.describe("this app (phone)", () => {
  test("a browser shows nothing about it", async ({ browser }) => {
    const me = await makePerson("member");
    const { page } = await newPerson(browser);
    await signInUi(page, me.email, me.password);
    await page.goto("/settings/preferences");
    await expect(page.getByRole("heading", { name: "Language and region" })).toBeVisible();
    await expect(page.getByText("Connected to")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Switch server" })).toHaveCount(0);
  });

  test("a single-server phone app names its server and offers no switch", async ({ browser }) => {
    const me = await makePerson("member");
    const { page } = await newPerson(browser);
    await page.addInitScript(fakeNative("android"));
    await signInUi(page, me.email, me.password);
    await page.goto("/settings/preferences");
    await expect(page.getByTestId("native-server-origin")).toHaveText(new URL(page.url()).origin);
    await expect(page.getByRole("button", { name: "Switch server" })).toHaveCount(0);
  });

  test("a multi-server phone app names its server and goes back to its launcher, at the app's own address", async ({ browser }) => {
    // (the iOS address, capacitor://localhost, is a unit test: a browser cannot open that scheme)
    const me = await makePerson("member");
    const { page } = await newPerson(browser, { userAgent: "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/120 Mobile Safari/537.36 HelixLauncher/1" });
    await page.addInitScript(fakeNative("android"));
    await signInUi(page, me.email, me.password);
    await page.goto("/settings/preferences");
    await expect(page.getByTestId("native-server-origin")).toHaveText(new URL(page.url()).origin);
    await page.route(/^https:\/\/localhost\//, (route) => route.fulfill({ contentType: "text/html", body: "<title>launcher</title>" }));
    await page.getByRole("button", { name: "Switch server" }).click();
    await expect(page).toHaveURL("https://localhost/?choose=1");
  });
});
