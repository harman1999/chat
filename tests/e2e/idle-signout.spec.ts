import { expect, test } from "@playwright/test";
import { newPerson, OWNER, cleanUp, signInUi } from "./helpers";

cleanUp();

// "Sign out when inactive" on the Authentication screen is a real setting, set in minutes: 1440 (24 hours) to begin with;
// any whole number can be typed, a preset button fills one in, and it survives a reload.
test("an administrator can choose, in minutes, when inactive people are signed out", async ({ browser }) => {
  const { page } = await newPerson(browser);
  await signInUi(page, OWNER.email, OWNER.password);
  await page.goto("/admin/authentication");

  const field = page.getByRole("spinbutton", { name: "Sign out when inactive, in minutes" });
  await expect(field).toHaveValue("1440");
  try {
    await field.fill("45");
    await field.press("Enter");
    await expect(page.getByText("Automatic sign-out saved")).toBeVisible();
    await page.reload();
    await expect(page.getByRole("spinbutton", { name: "Sign out when inactive, in minutes" })).toHaveValue("45");

    // Not a whole number of minutes, or none at all: refused, nothing saved.
    await page.getByRole("spinbutton", { name: "Sign out when inactive, in minutes" }).fill("0");
    await page.getByRole("spinbutton", { name: "Sign out when inactive, in minutes" }).press("Enter");
    await expect(page.getByText(/use a whole number of minutes/)).toBeVisible();
    await expect(page.getByRole("spinbutton", { name: "Sign out when inactive, in minutes" })).toHaveValue("45");
  } finally {
    // The test stack is shared by the other files: put it back.
    await page.goto("/admin/authentication");
    await page.getByRole("button", { name: "24 hours" }).last().click();
    await expect(page.getByRole("spinbutton", { name: "Sign out when inactive, in minutes" })).toHaveValue("1440");
  }
});
