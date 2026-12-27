import { expect, test } from "@playwright/test";
import { newPerson, OWNER, cleanUp, signInUi } from "./helpers";

cleanUp();

// "Sign out when inactive" on the Authentication screen is a real setting: a number with a unit (minutes, hours, days, months),
// 1 day to begin with, saved as minutes and kept across a reload.
test("an administrator can choose, in minutes, hours, days or months, when inactive people are signed out", async ({ browser }) => {
  const { page } = await newPerson(browser);
  await signInUi(page, OWNER.email, OWNER.password);
  await page.goto("/admin/authentication");

  const amount = () => page.getByRole("spinbutton", { name: "Sign out when inactive, amount" });
  const unit = () => page.getByRole("combobox", { name: "Sign out when inactive, unit" });
  await expect(amount()).toHaveValue("1");
  await expect(unit()).toHaveValue("days");
  try {
    await unit().selectOption("minutes");
    await expect(amount()).toHaveValue("1440"); // the same length, said in the new unit
    await amount().fill("45");
    await amount().press("Enter");
    await expect(page.getByText("Automatic sign-out saved")).toBeVisible();
    await page.reload();
    await expect(amount()).toHaveValue("45");
    await expect(unit()).toHaveValue("minutes");

    await unit().selectOption("hours");
    await amount().fill("3");
    await amount().press("Enter");
    await expect(page.getByText("Automatic sign-out saved")).toBeVisible();
    await page.reload();
    await expect(amount()).toHaveValue("3");
    await expect(unit()).toHaveValue("hours");

    await unit().selectOption("months");
    await amount().fill("2");
    await amount().press("Enter");
    await expect(page.getByText("Automatic sign-out saved")).toBeVisible();
    await page.reload();
    await expect(amount()).toHaveValue("2");
    await expect(unit()).toHaveValue("months");

    // More than a year, or none: refused, nothing saved.
    await amount().fill("13");
    await amount().press("Enter");
    await expect(page.getByText(/use a whole length of time/)).toBeVisible();
    await expect(amount()).toHaveValue("2");
  } finally {
    // The test stack is shared by the other files: put it back.
    await page.goto("/admin/authentication");
    await unit().selectOption("days");
    await amount().fill("1");
    await amount().press("Enter");
    await page.reload();
    await expect(amount()).toHaveValue("1");
    await expect(unit()).toHaveValue("days");
  }
});
