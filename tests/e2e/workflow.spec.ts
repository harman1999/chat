import { expect, test } from "@playwright/test";
import { cleanUp, makePerson, newPerson, signInUi, unique } from "./helpers";

cleanUp();

test.describe("workflows (administration)", () => {
  test("an administrator makes a workflow, turns it off, reads its history, and removes it", async ({ browser }) => {
    const admin = await makePerson("admin");
    const { page, watch } = await newPerson(browser);
    await signInUi(page, admin.email, admin.password);
    await page.goto("/admin/system");

    const name = unique("Answer");
    await page.locator("#wf-name").fill(name);
    await page.getByLabel("In channel").selectOption({ index: 1 });
    await page.getByLabel("Word or phrase").fill("e2e-keyword");
    await page.getByLabel("Step 1 channel").selectOption({ index: 1 });
    await page.getByLabel("Step 1 message").fill("Hello {{user}}");
    await page.getByRole("button", { name: "Save workflow" }).click();

    const list = page.getByRole("list", { name: "Workflows" });
    await expect(list.getByText(name)).toBeVisible();
    await expect(list).toContainText("e2e-keyword");
    const toggle = page.getByRole("switch", { name: `${name} on` });
    await expect(toggle).toBeChecked();
    await toggle.click();
    await expect(toggle).not.toBeChecked();

    await list.getByRole("button", { name: "History" }).click();
    await expect(page.getByRole("list", { name: `${name} history` })).toContainText("It has not run yet");
    await list.getByRole("button", { name: "Remove" }).click();
    await expect(list.getByText(name)).toHaveCount(0);
    watch.expectNone();
  });

  test("the Save button stays off until the form is complete", async ({ browser }) => {
    const admin = await makePerson("admin");
    const { page } = await newPerson(browser);
    await signInUi(page, admin.email, admin.password);
    await page.goto("/admin/system");
    const save = page.getByRole("button", { name: "Save workflow" });
    await expect(save).toBeDisabled();
    await page.locator("#wf-name").fill("x");
    await page.getByLabel("In channel").selectOption({ index: 1 });
    await page.getByLabel("Word or phrase").fill("word");
    await expect(save).toBeDisabled(); // no step yet
    await page.getByLabel("Step 1 channel").selectOption({ index: 1 });
    await page.getByLabel("Step 1 message").fill("hi");
    await expect(save).toBeEnabled();
  });
});
