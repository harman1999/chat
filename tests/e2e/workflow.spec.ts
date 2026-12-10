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

  test("an administrator changes a saved workflow: Edit fills the form, Update workflow keeps it as one workflow", async ({ browser }) => {
    const admin = await makePerson("admin");
    const { page, watch } = await newPerson(browser);
    await signInUi(page, admin.email, admin.password);
    await page.goto("/admin/system");

    const name = unique("Change");
    await page.locator("#wf-name").fill(name);
    await page.getByLabel("In channel").selectOption({ index: 1 });
    await page.getByLabel("Word or phrase").fill("first-word");
    await page.getByLabel("Step 1 channel").selectOption({ index: 1 });
    await page.getByLabel("Step 1 message").fill("Hello {{user}}");
    await page.getByRole("button", { name: "Save workflow" }).click();
    const list = page.getByRole("list", { name: "Workflows" });
    await expect(list).toContainText("first-word");

    await list.getByRole("button", { name: "Edit" }).last().click();
    await expect(page.getByLabel("Word or phrase")).toHaveValue("first-word"); // the form now holds it
    await expect(page.getByLabel("Step 1 message")).toHaveValue("Hello {{user}}");
    await page.getByLabel("Word or phrase").fill("second-word");
    await page.getByLabel("Step 1 message").fill("Changed for {{user}}");
    await page.getByRole("button", { name: "Update workflow" }).click();

    await expect(page.getByText("Workflow saved")).toBeVisible();
    await expect(list).toContainText("second-word");
    await expect(list).not.toContainText("first-word");
    await expect(list.getByText(name)).toHaveCount(1); // changed in place, not copied
    await expect(page.getByRole("button", { name: "Save workflow" })).toBeVisible(); // the form is back to making a new one
    await list.getByRole("button", { name: "Remove" }).last().click();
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

test.describe("workflow triggers and conditions", () => {
  test("a reaction trigger with an emoji and an only-if condition is saved, described, and loaded back for editing", async ({ browser }) => {
    const admin = await makePerson("admin");
    const { page, watch } = await newPerson(browser);
    await signInUi(page, admin.email, admin.password);
    await page.goto("/admin/system");

    const name = unique("Cheer");
    await page.locator("#wf-name").fill(name);
    await page.getByLabel("When", { exact: true }).selectOption("reaction_added");
    await page.getByLabel("In channel").selectOption({ index: 1 });
    await page.getByLabel("Emoji").fill("🎉");
    await page.getByRole("button", { name: "Only if…" }).click();
    await page.getByLabel("Condition 1 text").fill("release");
    await page.getByLabel("Step 1 channel").selectOption({ index: 1 });
    await page.getByLabel("Step 1 message").fill("{{user}} cheered {{emoji}} for {{text}}");
    await page.getByRole("button", { name: "Save workflow" }).click();

    const list = page.getByRole("list", { name: "Workflows" });
    await expect(list.getByText(name)).toBeVisible();
    await expect(list).toContainText("someone reacts with 🎉");
    await expect(list).toContainText("only if the text has “release”");

    // loaded back into the form for changing, with the emoji and the condition
    await list.getByRole("button", { name: "Edit" }).last().click();
    await expect(page.getByLabel("Emoji")).toHaveValue("🎉");
    await expect(page.getByLabel("Condition 1 text")).toHaveValue("release");
    await page.getByRole("button", { name: "Remove condition 1" }).click();
    await page.getByRole("button", { name: "Update workflow" }).click();
    await expect(page.getByText("Workflow saved")).toBeVisible();
    await expect(list).not.toContainText("only if the text has");
    await list.getByRole("button", { name: "Remove" }).last().click();
    watch.expectNone();
  });

  test("a join trigger offers only conditions about who, and drops text conditions it cannot use", async ({ browser }) => {
    const admin = await makePerson("admin");
    const { page } = await newPerson(browser);
    await signInUi(page, admin.email, admin.password);
    await page.goto("/admin/system");
    await page.getByRole("button", { name: "Only if…" }).click(); // for a keyword trigger: a text condition
    await expect(page.getByLabel("Condition 1 text")).toBeVisible();
    await page.getByLabel("When", { exact: true }).selectOption("member_joined");
    await expect(page.getByLabel("Condition 1 text")).toHaveCount(0); // dropped: a join has no text
    await page.getByRole("button", { name: "Only if…" }).click();
    const options = await page.getByLabel("Condition 1", { exact: true }).locator("option").allTextContents();
    expect(options).toEqual(["It was done by", "It was not done by"]);
  });
});
