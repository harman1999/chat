import { expect, test } from "@playwright/test";
import { composer, makePerson, newPerson, OWNER, cleanUp, signInUi } from "./helpers";

cleanUp();

// Admin → System has real "Longest message" and "Description" fields. Members then see the count in the composer, and Send is off
// while a message is over the limit.
test("an administrator sets the longest message, and the composer holds people to it", async ({ browser }) => {
  const boss = await newPerson(browser);
  await signInUi(boss.page, OWNER.email, OWNER.password);
  await boss.page.goto("/admin/system");
  try {
    await boss.page.getByLabel("Longest message").fill("60");
    await boss.page.getByLabel("Description").fill("Welcome to the test workspace");
    await boss.page.getByRole("button", { name: "Save changes" }).click();
    await expect(boss.page.getByText("Settings saved")).toBeVisible();

    // a value the server would refuse is turned away on the screen, with Save off
    await boss.page.getByLabel("Longest message").fill("5");
    await expect(boss.page.getByText("Use a whole number from 50 to 12,000.")).toBeVisible();
    await expect(boss.page.getByRole("button", { name: "Save changes" })).toBeDisabled();
    await boss.page.getByLabel("Longest message").fill("60");

    // a person in the workspace
    const person = await makePerson();
    const { page } = await newPerson(browser);
    await signInUi(page, person.email, person.password);
    await composer(page).fill("x".repeat(40));
    await expect(page.getByText(/\/ 60/)).toHaveCount(0); // far from the limit: nothing shown
    await composer(page).fill("x".repeat(55));
    await expect(page.getByText("55 / 60")).toBeVisible();
    await expect(page.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
    await composer(page).fill("x".repeat(70));
    await expect(page.getByText("70 / 60 · too long to send")).toBeVisible();
    await expect(page.getByRole("button", { name: "Send", exact: true })).toBeDisabled();
    await composer(page).fill("x".repeat(60));
    await expect(page.getByRole("button", { name: "Send", exact: true })).toBeEnabled();

    // and the sign-in page shows the description to someone who is not signed in
    const visitor = await newPerson(browser);
    await visitor.page.goto("/login");
    await expect(visitor.page.getByText("Welcome to the test workspace")).toBeVisible();
  } finally {
    // The test stack is shared by the other files: put it back.
    await boss.page.goto("/admin/system");
    await boss.page.getByLabel("Longest message").fill("12000");
    await boss.page.getByLabel("Description").fill("");
    await boss.page.getByRole("button", { name: "Save changes" }).click();
    await expect(boss.page.getByText("Settings saved")).toBeVisible();
  }
});
