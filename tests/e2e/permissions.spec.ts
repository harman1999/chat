import { expect, test } from "@playwright/test";
import { alertOf, makePerson, newPerson, OWNER, cleanUp, signInUi } from "./helpers";

cleanUp();

test.describe("what each person sees", () => {
  test("an ordinary member is not offered Administration, and cannot open it by typing the address", async ({ browser }) => {
    const person = await makePerson("member");
    const { page } = await newPerson(browser);
    await signInUi(page, person.email, person.password);
    await page.getByRole("button", { name: /Open the menu/ }).click();
    await expect(page.getByRole("menuitem", { name: /Administration/i })).toHaveCount(0);
    await page.keyboard.press("Escape");

    for (const path of ["/admin", "/admin/users", "/admin/roles", "/admin/authentication", "/admin/audit-log"]) {
      await page.goto(path);
      await page.waitForLoadState("networkidle").catch(() => undefined);
      const body = await page.locator("body").innerText();
      // Either sent away from /admin, or told no — but never shown the data.
      const sentAway = !new URL(page.url()).pathname.startsWith("/admin");
      expect(sentAway || /not allowed|permission|access|forbidden|denied/i.test(body), `${path}: ${page.url()}`).toBe(true);
      expect(body, `${path} showed the owner's account to a member`).not.toContain(OWNER.email);
    }
  });

  test("an administrator is offered Administration and can open the user list", async ({ browser }) => {
    const { page } = await newPerson(browser);
    await signInUi(page, OWNER.email, OWNER.password);
    await page.getByRole("button", { name: /Open the menu/ }).click();
    await expect(page.getByRole("menuitem", { name: /Administration/i })).toBeVisible();
    await page.keyboard.press("Escape");
    await page.goto("/admin/users");
    await expect(page.getByText(OWNER.email).first()).toBeVisible();
  });

  test("a deactivated person is signed out of the page they have open, and cannot sign back in", async ({ browser }) => {
    test.setTimeout(90_000);
    const person = await makePerson("member");
    const owner = await newPerson(browser);
    const victim = await newPerson(browser);
    await signInUi(victim.page, person.email, person.password);
    await signInUi(owner.page, OWNER.email, OWNER.password);

    await owner.page.goto("/admin/users");
    const row = owner.page.getByRole("row").filter({ hasText: person.email });
    await expect(row).toBeVisible();
    await row.getByRole("button", { name: `Actions for ${person.name}` }).click();
    await owner.page.getByRole("menuitem", { name: "Deactivate account" }).click();
    await owner.page.getByRole("button", { name: "Yes, deactivate" }).click();
    await expect(owner.page.getByText("Account deactivated")).toBeVisible();

    await victim.page.goto("/workspace");
    await expect(victim.page).toHaveURL(/\/login/, { timeout: 15_000 });
    await victim.page.getByLabel("Email address").fill(person.email);
    await victim.page.getByLabel("Password").fill(person.password);
    await victim.page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(victim.page).toHaveURL(/\/login/);
    await expect(alertOf(victim.page)).toBeVisible();
  });
});
