import { expect, test } from "@playwright/test";
import { asOwner, cleanUp, composer, makePerson, newPerson, signInUi, unique } from "./helpers";

cleanUp();

test.describe("keyboard shortcuts", () => {
  test("Ctrl+J jumps to a conversation by name; Alt+Shift+Down goes to the next one with something unread", async ({ browser }) => {
    const alpha = unique("e2e-alpha");
    const beta = unique("e2e-beta");
    const alphaId = (await asOwner("POST", "/channels", { name: alpha, kind: "public" })).data.id as string;
    const betaId = (await asOwner("POST", "/channels", { name: beta, kind: "public" })).data.id as string;
    const me = await makePerson("member");
    for (const id of [alphaId, betaId]) expect((await asOwner("POST", `/channels/${id}/members`, { userIds: [me.id] })).status).toBeLessThan(300);

    const { page, watch } = await newPerson(browser);
    await signInUi(page, me.email, me.password);
    const row = (name: string) => page.getByRole("button", { name: new RegExp(name) });
    const isOpen = (name: string) => expect(row(name)).toHaveAttribute("aria-current", "page");

    // Jump by name
    await page.keyboard.press("Control+J");
    const box = page.getByRole("combobox", { name: "Jump to a conversation" });
    await expect(box).toBeVisible();
    await box.fill(alpha);
    await expect(page.getByRole("option")).toHaveCount(1);
    await page.keyboard.press("Enter");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await isOpen(alpha);

    // Nothing unread anywhere else yet: the shortcut stays where it is
    await page.keyboard.press("Alt+Shift+ArrowDown");
    await isOpen(alpha);

    // Someone writes in the other channel; the shortcut takes us there
    const text = unique("unread");
    expect((await asOwner("POST", `/channels/${betaId}/messages`, { body: text })).status).toBeLessThan(300);
    // The badge after the name: a bare /1/ would match the name itself (it ends in random hex), before the message has arrived.
    await expect(row(beta)).toHaveText(new RegExp(`${beta}\\s*1\\s*$`), { timeout: 15_000 });
    await page.keyboard.press("Alt+Shift+ArrowDown");
    await isOpen(beta);
    await expect(composer(page)).toBeVisible();

    // Escape closes the jump box without going anywhere
    await page.keyboard.press("Control+J");
    await expect(box).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await isOpen(beta);
    watch.expectNone();
  });
});
