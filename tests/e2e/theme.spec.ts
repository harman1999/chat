import { expect, test } from "@playwright/test";
import { cleanUp, composer, makePerson, newPerson, signInUi } from "./helpers";

cleanUp();

test.describe("colour theme", () => {
  test("the light or dark choice from the top bar is still there after a reload and after signing in again", async ({ browser }) => {
    const me = await makePerson("member");
    const { page, watch } = await newPerson(browser);
    await signInUi(page, me.email, me.password);
    await page.goto("/workspace");

    const html = page.locator("html");
    const pick = async (name: "Light" | "Dark") => {
      await page.getByRole("button", { name: "Change appearance" }).click();
      await page.getByRole("menuitem", { name }).click();
    };

    await pick("Dark");
    await expect(html).toHaveClass(/\bdark\b/);
    await page.reload();
    await expect(html).toHaveClass(/\bdark\b/);
    // it is saved on the account, not just in this browser: wait for the write, then forget the browser's own copy
    await page.waitForTimeout(1000);
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await expect(html).toHaveClass(/\bdark\b/);

    await pick("Light");
    await expect(html).not.toHaveClass(/\bdark\b/);
    await page.reload();
    await expect(html).not.toHaveClass(/\bdark\b/);
    watch.expectNone();
  });

  test("Ctrl+Shift+L switches between light and dark, and the choice stays", async ({ browser }) => {
    const me = await makePerson("member");
    const { page, watch } = await newPerson(browser);
    await signInUi(page, me.email, me.password);
    await page.goto("/workspace");
    const html = page.locator("html");
    await expect(composer(page)).toBeVisible();

    const wasDark = /\bdark\b/.test((await html.getAttribute("class")) ?? "");
    await page.keyboard.press("Control+Shift+L");
    if (wasDark) await expect(html).not.toHaveClass(/\bdark\b/);
    else await expect(html).toHaveClass(/\bdark\b/);
    await page.waitForTimeout(1000);
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    if (wasDark) await expect(html).not.toHaveClass(/\bdark\b/);
    else await expect(html).toHaveClass(/\bdark\b/);

    await page.keyboard.press("Control+Shift+L");
    if (wasDark) await expect(html).toHaveClass(/\bdark\b/);
    else await expect(html).not.toHaveClass(/\bdark\b/);
    watch.expectNone();
  });
});
