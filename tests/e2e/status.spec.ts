import { expect, test } from "@playwright/test";
import { makePerson, newPerson, cleanUp, signInUi } from "./helpers";

cleanUp();

// Setting a status from the account menu: "Set a status" closes the menu and opens the editor in its own window,
// which must stay open while it is used (a suggestion, typing, the emoji button), save, and show on the menu.
// (It used to be a popover inside the menu, which closed itself.)
test("a status can be set from the account menu", async ({ browser }) => {
  const person = await makePerson();
  const { page } = await newPerson(browser);
  await signInUi(page, person.email, person.password);
  await page.goto("/workspace");

  await page.getByRole("button", { name: /^Account menu/ }).click();
  await page.getByRole("menuitem", { name: "Set a status" }).click();

  const dialog = page.getByRole("dialog", { name: "Set your status" });
  const field = dialog.getByLabel("Status message");
  await expect(field).toBeVisible();

  await dialog.getByLabel("Change status emoji").click();
  await expect(field).toBeVisible();
  await dialog.getByRole("button", { name: /Heads down/ }).click();
  await expect(field).toHaveValue("Heads down");
  await field.fill("Reviewing the release");
  await expect(field).toBeVisible();
  await dialog.getByRole("button", { name: "Save status" }).click();
  await expect(page.getByText("Status updated")).toBeVisible();
  await expect(dialog).toBeHidden();

  // It stuck: reopen the menu after a reload and it is there, and it can be cleared.
  await page.reload();
  await page.getByRole("button", { name: /^Account menu/ }).click();
  await expect(page.getByRole("menuitem", { name: /Reviewing the release/ })).toBeVisible();
  await page.getByRole("menuitem", { name: /Reviewing the release/ }).click();
  await page.getByRole("dialog", { name: "Set your status" }).getByRole("button", { name: "Clear status" }).click();
  await expect(page.getByText("Status cleared")).toBeVisible();
});

test("a status can be set from Settings → Profile", async ({ browser }) => {
  const person = await makePerson();
  const { page } = await newPerson(browser);
  await signInUi(page, person.email, person.password);
  await page.goto("/settings/profile");
  await page.getByRole("button", { name: "Set a status" }).click();
  await page.getByLabel("Status message").fill("From settings");
  await page.getByRole("button", { name: "Save status" }).click();
  await expect(page.getByText("Status updated")).toBeVisible();
});
