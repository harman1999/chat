import { expect, test } from "@playwright/test";
import { asOwner, cleanUp, makePerson, newPerson, OWNER, signInUi, unique } from "./helpers";

cleanUp();

test.describe("per-guest channel limits", () => {
  test.afterAll(async () => {
    await asOwner("PATCH", "/admin/settings", { allowGuestAccounts: false });
  });

  test("an administrator keeps a guest to chosen channels; nobody can add them elsewhere; the limit can be lifted", async ({ browser }) => {
    expect((await asOwner("PATCH", "/admin/settings", { allowGuestAccounts: true })).status).toBeLessThan(300);
    const keep = unique("e2e-keep");
    const other = unique("e2e-other");
    const keepId = (await asOwner("POST", "/channels", { name: keep, kind: "public" })).data.id as string;
    const otherId = (await asOwner("POST", "/channels", { name: other, kind: "public" })).data.id as string;
    const guest = await makePerson("guest");
    expect((await asOwner("POST", `/channels/${otherId}/members`, { userIds: [guest.id] })).status).toBeLessThan(300);

    const { page, watch } = await newPerson(browser);
    await signInUi(page, OWNER.email, OWNER.password);
    await page.goto("/admin/users");
    await page.getByRole("button", { name: `Actions for ${guest.name}` }).click();
    await page.getByRole("menuitem", { name: "Limit channels…" }).click();

    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Keep them to a list of channels").check();
    await dialog.getByRole("group", { name: "Channels they may be in" }).getByLabel(`#${keep}`).check();
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    // they are already in a channel that is not listed: the server says so, and nothing changes until it is confirmed
    await expect(dialog.getByRole("alert")).toContainText("not on the list");
    await expect(dialog.getByRole("alert")).toContainText(other);
    await dialog.getByRole("button", { name: "Remove them from those channels and save" }).click();
    await expect(page.getByText("Channel limits saved")).toBeVisible();
    await expect(page.getByText("Limited to 1 channel", { exact: true })).toBeVisible();

    // the limit holds for everyone, by the API too
    const refused = await asOwner("POST", `/channels/${otherId}/members`, { userIds: [guest.id] });
    expect(refused.status).toBe(403);
    expect(refused.data.code).toBe("guest_channel_limit");
    expect((await asOwner("POST", `/channels/${keepId}/members`, { userIds: [guest.id] })).status).toBeLessThan(300);

    // lifting it
    await page.getByRole("button", { name: `Actions for ${guest.name}` }).click();
    await page.getByRole("menuitem", { name: "Change channel limits…" }).click();
    await dialog.getByLabel("Keep them to a list of channels").uncheck();
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByText("No channel limits")).toBeVisible();
    await expect(page.getByText(/Limited to \d channel/)).toHaveCount(0);
    expect((await asOwner("POST", `/channels/${otherId}/members`, { userIds: [guest.id] })).status).toBeLessThan(300);

    // a member has no such action
    const member = await makePerson("member");
    await page.reload();
    await page.getByRole("button", { name: `Actions for ${member.name}` }).click();
    await expect(page.getByRole("menuitem", { name: /channel limits?|Limit channels/ })).toHaveCount(0);
    // the only thing the browser saw go wrong is the 409 provoked on purpose above
    expect(watch.problems().map((line) => line.replace(/\/users\/[^/]+\//, "/users/ID/"))).toEqual(["409 PUT /api/v1/admin/users/ID/channel-limit"]);
  });

  test("an administrator allows a guest at most a number of channels; the next one is refused; the number can be lifted", async ({ browser }) => {
    expect((await asOwner("PATCH", "/admin/settings", { allowGuestAccounts: true })).status).toBeLessThan(300);
    const [one, two, three] = await Promise.all([1, 2, 3].map(async (n) => (await asOwner("POST", "/channels", { name: unique(`e2e-cap${n}`), kind: "public" })).data.id as string));
    const guest = await makePerson("guest");
    for (const channelId of [one, two]) expect((await asOwner("POST", `/channels/${channelId}/members`, { userIds: [guest.id] })).status).toBeLessThan(300);

    const { page, watch } = await newPerson(browser);
    await signInUi(page, OWNER.email, OWNER.password);
    await page.goto("/admin/users");
    await page.getByRole("button", { name: `Actions for ${guest.name}` }).click();
    await page.getByRole("menuitem", { name: "Limit channels…" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Allow at most a number of channels").check();
    await dialog.getByLabel("Most channels").fill("1");
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    // they are in two already: the server says so, and nothing is changed or taken away
    await expect(dialog.getByRole("alert")).toContainText("2 channels");
    await dialog.getByLabel("Most channels").fill("2");
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByText("Channel limits saved")).toBeVisible();
    await expect(page.getByText("At most 2 channels", { exact: true })).toBeVisible();

    // full: the next channel is refused, by the API too
    const refused = await asOwner("POST", `/channels/${three}/members`, { userIds: [guest.id] });
    expect(refused.status).toBe(403);
    expect(refused.data.code).toBe("guest_channel_cap");

    // lifting it
    await page.getByRole("button", { name: `Actions for ${guest.name}` }).click();
    await page.getByRole("menuitem", { name: "Change channel limits…" }).click();
    await dialog.getByLabel("Allow at most a number of channels").uncheck();
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByText("No channel limits")).toBeVisible();
    await expect(page.getByText(/At most \d channel/)).toHaveCount(0);
    expect((await asOwner("POST", `/channels/${three}/members`, { userIds: [guest.id] })).status).toBeLessThan(300);
    // the only thing the browser saw go wrong is the 409 provoked on purpose above
    expect(watch.problems().map((line) => line.replace(/\/users\/[^/]+\//, "/users/ID/"))).toEqual(["409 PUT /api/v1/admin/users/ID/channel-cap"]);
  });
});
