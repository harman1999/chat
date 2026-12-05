import { expect, test } from "@playwright/test";
import { alertOf, composer, makePerson, newPerson, OWNER, cleanUp, signInUi, signOutUi } from "./helpers";

cleanUp();

test.describe("signing in and out", () => {
  test("the sign-in page is clean: it shows no error before anyone has done anything, and nothing fails to load", async ({ browser }) => {
    const { page, watch } = await newPerson(browser);
    await page.goto("/login");
    await expect(page.getByRole("heading", { name: "Sign in to Helix" })).toBeVisible();
    // Nobody's address is filled in for a stranger (a leftover demo address used to be).
    await expect(page.getByLabel("Email address")).toHaveValue("");
    await expect(page.getByLabel("Password")).toHaveValue("");
    await page.waitForTimeout(1_500); // long enough for the passkey autofill attempt to have run
    await expect(alertOf(page)).toHaveCount(0);
    expect(await page.locator("body").innerText()).not.toMatch(/not supported|credentials/i);
    watch.expectNone();
  });

  test("a wrong password is refused with one plain message, and stays on the page", async ({ browser }) => {
    const { page } = await newPerson(browser);
    await page.goto("/login");
    await page.getByLabel("Email address").fill(OWNER.email);
    await page.getByLabel("Password").fill("not-the-password");
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(alertOf(page)).toHaveText("Email or password is incorrect.");
    await expect(page).toHaveURL(/\/login/);
    // The same words for an address that does not exist: the page does not say which part was wrong.
    await page.getByLabel("Email address").fill("nobody@test.helix.invalid");
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(alertOf(page)).toHaveText("Email or password is incorrect.");
  });

  test("the right password opens the workspace, and Enter alone submits", async ({ browser }) => {
    const person = await makePerson();
    const { page, watch } = await newPerson(browser);
    await page.goto("/login");
    await page.getByLabel("Email address").fill(person.email);
    await page.getByLabel("Password").fill(person.password);
    await page.getByLabel("Password").press("Enter");
    await page.waitForURL(/\/workspace/);
    await expect(composer(page)).toBeVisible();
    await expect(page.getByRole("button", { name: new RegExp(`Account menu for ${person.name}`) })).toBeVisible();
    watch.expectNone();
  });

  test("the session survives a reload, and signing out ends it for good", async ({ browser }) => {
    const person = await makePerson();
    const { page, context } = await newPerson(browser);
    await signInUi(page, person.email, person.password);
    await page.reload();
    await expect(composer(page)).toBeVisible();

    await signOutUi(page);
    expect((await context.cookies()).some((cookie) => cookie.name === "helix_session" && cookie.value)).toBe(false);
    await page.goto("/workspace");
    await expect(page).toHaveURL(/\/login/);
    // The back button does not bring the workspace back either.
    await page.goBack();
    await expect(page.getByRole("heading", { name: "Sign in to Helix" })).toBeVisible();
  });

  test("a signed-out visitor is sent to sign in from every private page", async ({ browser }) => {
    const { page } = await newPerson(browser);
    for (const path of ["/workspace", "/settings", "/settings/profile", "/admin", "/admin/users"]) {
      await page.goto(path);
      await expect(page, path).toHaveURL(/\/login/);
    }
  });

  test("signing in from a second browser leaves the first one signed in", async ({ browser }) => {
    const person = await makePerson();
    const [a, b] = [await newPerson(browser), await newPerson(browser)];
    await signInUi(a.page, person.email, person.password);
    await signInUi(b.page, person.email, person.password);
    await a.page.reload();
    await expect(composer(a.page)).toBeVisible();
  });
});
