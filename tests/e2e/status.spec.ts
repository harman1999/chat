import { expect, test } from "@playwright/test";
import { makePerson, newPerson, cleanUp, signInUi } from "./helpers";

cleanUp();

// Setting a status from the account menu: the editor must stay open while it is used (a click on a suggestion,
// typing, the emoji button), save, and show on the menu afterwards. It reported "closes when I click it".
test("a status can be set from the account menu", async ({ browser }) => {
  const person = await makePerson();
  const { page } = await newPerson(browser);
  await signInUi(page, person.email, person.password);
  await page.goto("/workspace");

  await page.getByRole("button", { name: /^Account menu/ }).click();
  await page.getByRole("button", { name: "Set a status" }).click();

  const field = page.getByLabel("Status message");
  await expect(field).toBeVisible();

  // Using the editor must not dismiss it.
  await page.getByLabel("Change status emoji").click();
  await expect(field).toBeVisible();
  await field.fill("Reviewing the release");
  await expect(field).toBeVisible();
  await page.getByRole("button", { name: /Heads down|In a meeting|Out sick|Commuting|Lunch|Vacationing/ }).first().click();
  await expect(field).toBeVisible();

  await field.fill("Reviewing the release");
  await page.getByRole("button", { name: "Save status" }).click();
  await expect(page.getByText("Status updated")).toBeVisible();

  // It stuck: reopen the menu and it is there.
  await page.reload();
  await page.getByRole("button", { name: /^Account menu/ }).click();
  await expect(page.getByRole("menu").getByRole("button", { name: /Reviewing the release/ })).toBeVisible();
});
