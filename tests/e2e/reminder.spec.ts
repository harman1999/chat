import { expect, test, type Page } from "@playwright/test";
import { cleanUp, composer, makePerson, messageWith, newPerson, send, signInUi, unique } from "./helpers";

cleanUp();

/** "YYYY-MM-DDTHH:mm" in the browser's own time zone, `minutes` from now: what a datetime-local box holds. */
const inBrowser = (page: Page, minutes: number) =>
  page.evaluate((offset) => {
    const date = new Date(Date.now() + offset * 60_000);
    return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
  }, minutes);

async function openCustomReminder(page: Page, text: string) {
  const message = messageWith(page, text);
  await message.hover();
  await message.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Remind me about this" }).click();
  await page.getByRole("menuitem", { name: /Pick a date and time/ }).click();
  await expect(page.getByRole("dialog", { name: "Remind me about this message" })).toBeVisible();
}

const waiting = async (page: Page) => ((await (await page.request.get("/api/v1/reminders")).json()) as { items: { messageId: string | null; remindAt: string }[] }).items;

test.describe("reminders at a chosen time", () => {
  test("a date and time of your own: set from the message menu, kept by the server, shown in the list", async ({ browser }) => {
    const person = await makePerson();
    const { page, watch } = await newPerson(browser);
    await signInUi(page, person.email, person.password);
    const text = unique("remind");
    await send(page, text);
    await expect(messageWith(page, text)).toBeVisible();

    await openCustomReminder(page, text);
    const chosen = await inBrowser(page, 3 * 24 * 60 + 37); // three days and a bit from now, at an odd minute
    await page.getByLabel("Date and time").fill(chosen);
    await page.getByRole("button", { name: "Set reminder" }).click();
    await expect(page.getByText("Reminder set").first()).toBeVisible();
    await expect(page.getByRole("dialog", { name: "Remind me about this message" })).toBeHidden();

    // The server holds exactly the instant that was chosen (to the minute), for this message.
    const [reminder] = await waiting(page);
    const expected = await page.evaluate((value) => new Date(value).toISOString(), chosen);
    expect(new Date(reminder.remindAt).toISOString()).toBe(expected);
    expect(await waiting(page)).toHaveLength(1);

    // ...and it is listed, where it can be removed.
    await page.getByRole("button", { name: "Send later" }).click();
    await page.getByRole("button", { name: /Scheduled and reminders/ }).click();
    await expect(page.getByRole("dialog").getByText(/Reminder ·/)).toBeVisible();
    watch.expectNone();
  });

  test("a time that has already passed is refused, and nothing is saved", async ({ browser }) => {
    const person = await makePerson();
    const { page } = await newPerson(browser);
    await signInUi(page, person.email, person.password);
    const text = unique("past");
    await send(page, text);
    await expect(messageWith(page, text)).toBeVisible();

    await openCustomReminder(page, text);
    await page.getByLabel("Date and time").fill(await inBrowser(page, -90));
    await page.getByRole("button", { name: "Set reminder" }).click();
    await expect(page.getByText("Choose a time in the future").first()).toBeVisible();
    expect(await waiting(page)).toHaveLength(0);
  });
});

test.describe("/remind in the message box", () => {
  test("offered in the command menu; plain words set a note to yourself, which shows in the list and is kept by the server", async ({ browser }) => {
    const person = await makePerson();
    const { page, watch } = await newPerson(browser);
    await signInUi(page, person.email, person.password);

    // The menu offers it as soon as a slash is typed.
    await composer(page).fill("/re");
    await expect(page.getByRole("option", { name: /\/remind/ })).toBeVisible();
    await composer(page).fill("");

    const note = unique("send the report");
    await composer(page).fill(`/remind tomorrow at 9:30 ${note}`);
    await composer(page).press("Enter");
    await expect(page.getByText(/Reminder set for .*9:30/)).toBeVisible();
    await expect(composer(page)).toHaveValue(""); // used, not posted as a message
    await expect(page.locator("article[data-message-id]").filter({ hasText: note })).toHaveCount(0);

    const [saved] = await waiting(page);
    expect(saved.messageId).toBeNull();
    const expected = await page.evaluate(() => {
      const date = new Date();
      date.setDate(date.getDate() + 1);
      date.setHours(9, 30, 0, 0);
      return date.toISOString();
    });
    expect(new Date(saved.remindAt).toISOString()).toBe(expected);

    await page.getByRole("button", { name: "Send later" }).click();
    await page.getByRole("button", { name: /Scheduled and reminders/ }).click();
    await expect(page.getByRole("dialog").getByText("Note to yourself")).toBeVisible();
    await expect(page.getByRole("dialog").getByText(note)).toBeVisible();
    watch.expectNone();
  });

  test("a time it cannot read says so, with examples, and keeps what you typed", async ({ browser }) => {
    const person = await makePerson();
    const { page } = await newPerson(browser);
    await signInUi(page, person.email, person.password);
    await composer(page).fill("/remind whenever call Anna");
    await composer(page).press("Enter");
    await expect(page.getByText(/could not tell when/i)).toBeVisible();
    await expect(composer(page)).toHaveValue("/remind whenever call Anna");
    expect(await waiting(page)).toHaveLength(0);
  });
});
