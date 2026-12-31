import { expect, test } from "@playwright/test";
import { cleanUp, makePerson, newPerson, signInUi, unique } from "./helpers";

cleanUp();

test.describe("task board", () => {
  test("add a card, edit it, move it to another column, and it is still there after a reload", async ({ browser }) => {
    const person = await makePerson();
    const { page, watch } = await newPerson(browser);
    await signInUi(page, person.email, person.password);
    await page.getByRole("button", { name: "Task board" }).click();
    const board = page.getByRole("region", { name: "Task board" });
    await expect(board.getByRole("region", { name: "To do" })).toBeVisible();

    const title = unique("card");
    await board.getByLabel("New task in To do").fill(title);
    await board.getByRole("button", { name: "Add task" }).first().click();
    await expect(board.getByRole("region", { name: "To do" }).getByText(title)).toBeVisible();

    await board.getByText(title).click();
    await board.getByLabel("Due date").fill("2020-01-02");
    await board.getByLabel("Move to").selectOption({ label: "Move to: Done" });
    await expect(board.getByRole("region", { name: "Done" }).getByText(title)).toBeVisible();
    await expect(board.getByRole("region", { name: "To do" }).getByText(title)).toHaveCount(0);

    await page.reload();
    await page.getByRole("button", { name: "Task board" }).click();
    await expect(page.getByRole("region", { name: "Task board" }).getByRole("region", { name: "Done" }).getByText(title)).toBeVisible();
    watch.expectNone();
  });

  test("a column can be added, and once it holds a card it has no remove button", async ({ browser }) => {
    const person = await makePerson();
    const { page } = await newPerson(browser);
    await signInUi(page, person.email, person.password);
    await page.getByRole("button", { name: "Task board" }).click();
    const board = page.getByRole("region", { name: "Task board" });
    const name = unique("col");
    await board.getByLabel("New column name").fill(name);
    await board.getByRole("button", { name: "Add column" }).click();
    const column = board.getByRole("region", { name });
    await expect(column).toBeVisible();
    await column.getByLabel(`New task in ${name}`).fill("x");
    await column.getByRole("button", { name: "Add task" }).click();
    await expect(column.getByText("x", { exact: true })).toBeVisible();
    await expect(column.getByRole("button", { name: `Remove column ${name}` })).toHaveCount(0);
  });

  test("dragging a card to another column, and onto another card, moves it there and it stays after a reload", async ({ browser }) => {
    const person = await makePerson();
    const { page } = await newPerson(browser);
    await signInUi(page, person.email, person.password);
    await page.getByRole("button", { name: "Task board" }).click();
    const board = page.getByRole("region", { name: "Task board" });
    const [first, second] = [unique("first"), unique("second")];
    for (const title of [first, second]) {
      await board.getByLabel("New task in To do").fill(title);
      await board.getByLabel("New task in To do").press("Enter");
      await expect(board.getByRole("region", { name: "To do" }).getByText(title)).toBeVisible();
    }
    const done = board.getByRole("region", { name: "Done" });
    await board.getByText(first, { exact: true }).dragTo(done);
    await expect(done.getByText(first, { exact: true })).toBeVisible();
    // Onto a card: it takes that card's place.
    await board.getByText(second, { exact: true }).dragTo(done.getByText(first, { exact: true }));
    const mine = async (region: typeof done) => (await region.locator("[data-card-id]").allInnerTexts()).map((text) => text.split("\n")[0]).filter((text) => text === first || text === second);
    await expect.poll(() => mine(done)).toEqual([second, first]);
    await page.reload();
    await page.getByRole("button", { name: "Task board" }).click();
    await expect.poll(() => mine(page.getByRole("region", { name: "Task board" }).getByRole("region", { name: "Done" }))).toEqual([second, first]);
  });

  test("comment on a card: it shows in the card, the count shows on the closed card, and the author can delete it", async ({ browser }) => {
    const person = await makePerson();
    const { page } = await newPerson(browser);
    await signInUi(page, person.email, person.password);
    await page.getByRole("button", { name: "Task board" }).click();
    const board = page.getByRole("region", { name: "Task board" });
    const title = unique("talk");
    await board.getByLabel("New task in To do").fill(title);
    await board.getByLabel("New task in To do").press("Enter");
    await board.getByText(title, { exact: true }).click();
    const comment = unique("note");
    await board.getByLabel("Write a comment").fill(comment);
    await board.getByLabel("Write a comment").press("Enter");
    await expect(board.getByText(comment)).toBeVisible();
    await board.getByRole("button", { name: "Cancel" }).click();
    await expect(board.locator("[data-card-id]").filter({ hasText: title })).toContainText("1 comment");
    await board.getByText(title, { exact: true }).click();
    await board.getByRole("button", { name: "Delete comment" }).click();
    await expect(board.getByText(comment)).toHaveCount(0);
  });

  test("make a playbook, run it: a card per step appears on the board", async ({ browser }) => {
    const person = await makePerson();
    const { page } = await newPerson(browser);
    await signInUi(page, person.email, person.password);
    await page.getByRole("button", { name: "Task board" }).click();
    const board = page.getByRole("region", { name: "Task board" });
    await board.getByRole("button", { name: "Playbooks" }).click();
    const name = unique("Welcome");
    const [one, two] = [unique("step-a"), unique("step-b")];
    await board.getByLabel("Playbook name").fill(name);
    await board.getByLabel("Playbook steps").fill(`${one}\n${two}`);
    await board.getByRole("button", { name: "Save playbook" }).click();
    await expect(board.getByRole("button", { name: `Run ${name}` })).toBeVisible();
    await board.getByRole("button", { name: `Run ${name}` }).click();
    const first = board.getByRole("region", { name: "To do" });
    await expect(first.getByText(one, { exact: true })).toBeVisible();
    await expect(first.getByText(two, { exact: true })).toBeVisible();
    await board.getByRole("button", { name: "Playbooks" }).click();
    await board.getByRole("button", { name: `Delete ${name}` }).click();
    await expect(board.getByRole("button", { name: `Run ${name}` })).toHaveCount(0);
  });
});
