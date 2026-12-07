import { expect, test } from "@playwright/test";
import { cleanUp, makePerson, newPerson, signInUi, unique } from "./helpers";

cleanUp();

test.describe("task board", () => {
  test("add a card, edit it, move it to another column, and it is still there after a reload", async ({ browser }) => {
    const person = await makePerson();
    const { page, watch } = await newPerson(browser);
    await signInUi(page, person.email, person.password);
    await page.getByRole("button", { name: "Task board" }).click();
    const board = page.getByRole("dialog");
    await expect(board.getByRole("region", { name: "To do" })).toBeVisible();

    const title = unique("card");
    await board.getByLabel("New card in To do").fill(title);
    await board.getByRole("button", { name: "Add card" }).first().click();
    await expect(board.getByRole("region", { name: "To do" }).getByText(title)).toBeVisible();

    await board.getByText(title).click();
    await board.getByLabel("Due date").fill("2020-01-02");
    await board.getByLabel("Move to").selectOption({ label: "Move to: Done" });
    await expect(board.getByRole("region", { name: "Done" }).getByText(title)).toBeVisible();
    await expect(board.getByRole("region", { name: "To do" }).getByText(title)).toHaveCount(0);

    await page.reload();
    await page.getByRole("button", { name: "Task board" }).click();
    await expect(page.getByRole("dialog").getByRole("region", { name: "Done" }).getByText(title)).toBeVisible();
    watch.expectNone();
  });

  test("a column can be added, and once it holds a card it has no remove button", async ({ browser }) => {
    const person = await makePerson();
    const { page } = await newPerson(browser);
    await signInUi(page, person.email, person.password);
    await page.getByRole("button", { name: "Task board" }).click();
    const board = page.getByRole("dialog");
    const name = unique("col");
    await board.getByLabel("New column name").fill(name);
    await board.getByRole("button", { name: "Add column" }).click();
    const column = board.getByRole("region", { name });
    await expect(column).toBeVisible();
    await column.getByLabel(`New card in ${name}`).fill("x");
    await column.getByRole("button", { name: "Add card" }).click();
    await expect(column.getByText("x", { exact: true })).toBeVisible();
    await expect(column.getByRole("button", { name: `Remove column ${name}` })).toHaveCount(0);
  });
});
