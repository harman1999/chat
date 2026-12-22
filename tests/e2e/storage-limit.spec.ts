import { expect, test } from "@playwright/test";
import { newPerson, OWNER, cleanUp, signInUi } from "./helpers";

cleanUp();

// "Maximum file size" on the File storage screen is a real field: it saves, it survives a reload, and a value
// the server would refuse (0, or above the 100 MB it reads into memory) is turned away before it is sent.
test("an administrator can change the maximum file size", async ({ browser }) => {
  const { page } = await newPerson(browser);
  await signInUi(page, OWNER.email, OWNER.password);
  await page.goto("/admin/storage");

  const field = page.getByLabel("Maximum file size");
  await expect(field).toBeVisible();
  try {
    await field.fill("25");
    await field.press("Enter");
    await expect(page.getByText("Maximum file size is now 25 MB")).toBeVisible();

    await page.reload();
    await expect(page.getByLabel("Maximum file size")).toHaveValue("25");

    // Above what the server takes: refused on the screen, and the saved value stays.
    await page.getByLabel("Maximum file size").fill("101");
    await page.getByLabel("Maximum file size").press("Enter");
    await expect(page.getByText("Use a whole number from 1 to 100")).toBeVisible();
    await expect(page.getByLabel("Maximum file size")).toHaveValue("25");
  } finally {
    // The test stack is shared by the other files: put it back.
    await page.goto("/admin/storage");
    const again = page.getByLabel("Maximum file size");
    await again.fill("50");
    await again.press("Enter");
    await expect(page.getByLabel("Maximum file size")).toHaveValue("50");
  }
});
