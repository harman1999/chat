import { expect, test } from "@playwright/test";
import { newPerson, OWNER, cleanUp, signInUi } from "./helpers";

cleanUp();

// "Sign out when inactive" on the Authentication screen is a real setting: 24 hours to begin with, it saves and survives a reload.
test("an administrator can choose when inactive people are signed out", async ({ browser }) => {
  const { page } = await newPerson(browser);
  await signInUi(page, OWNER.email, OWNER.password);
  await page.goto("/admin/authentication");

  const group = page.getByRole("radiogroup", { name: "Sign out when inactive" });
  await expect(group).toBeVisible();
  await expect(group.getByRole("radio", { name: "24 hours" })).toHaveAttribute("aria-checked", "true");
  try {
    await group.getByRole("radio", { name: "7 days" }).click();
    await expect(page.getByText("Automatic sign-out saved")).toBeVisible();
    await page.reload();
    await expect(page.getByRole("radiogroup", { name: "Sign out when inactive" }).getByRole("radio", { name: "7 days" })).toHaveAttribute("aria-checked", "true");
  } finally {
    // The test stack is shared by the other files: put it back.
    await page.goto("/admin/authentication");
    await page.getByRole("radiogroup", { name: "Sign out when inactive" }).getByRole("radio", { name: "24 hours" }).click();
    await expect(page.getByRole("radiogroup", { name: "Sign out when inactive" }).getByRole("radio", { name: "24 hours" })).toHaveAttribute("aria-checked", "true");
  }
});
