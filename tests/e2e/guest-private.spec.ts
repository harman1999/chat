import { expect, test } from "@playwright/test";
import { asOwner, cleanUp, newPerson, OWNER, signInUi, unique } from "./helpers";

cleanUp();

test.describe("guest links and private channels", () => {
  test.afterAll(async () => {
    await asOwner("PATCH", "/admin/settings", { allowGuestAccounts: false });
  });

  test("a private channel is offered only apart, and the link cannot be made until the maker says they know", async ({ browser }) => {
    expect((await asOwner("PATCH", "/admin/settings", { allowGuestAccounts: true })).status).toBeLessThan(300);
    const name = unique("e2e-private");
    expect((await asOwner("POST", "/channels", { name, kind: "private", memberIds: [] })).status).toBeLessThan(300);

    const { page, watch } = await newPerson(browser);
    await signInUi(page, OWNER.email, OWNER.password);
    await page.getByRole("button", { name: /workspace menu|^Test|Helix/i }).first().click().catch(() => {});
    await page.getByRole("menuitem", { name: /Invite people/ }).click();

    const dialog = page.getByRole("dialog");
    await dialog.getByRole("radio", { name: "Guest" }).check().catch(async () => dialog.getByText("Guest", { exact: true }).click());
    const privateBox = dialog.getByRole("group", { name: "Private channels (optional)" }).getByLabel(`#${name}`);
    await expect(privateBox).toBeVisible();
    // the public list does not offer it
    await expect(dialog.getByRole("group", { name: "Channels they can use" }).getByText(`#${name}`)).toHaveCount(0);

    const create = dialog.getByRole("button", { name: /Create invite link/ });
    await privateBox.check();
    await expect(create).toBeDisabled(); // not until they say they know
    await dialog.getByLabel(/I understand that anyone who uses this link/).check();
    await expect(create).toBeEnabled();
    await dialog.getByLabel(/I understand that anyone who uses this link/).uncheck();
    await expect(create).toBeDisabled();
    await privateBox.uncheck(); // nothing private chosen: no confirmation needed
    await expect(create).toBeEnabled();
    watch.expectNone();
  });
});
