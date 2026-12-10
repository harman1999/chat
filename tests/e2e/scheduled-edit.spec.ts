import { expect, test, type Page } from "@playwright/test";
import { cleanUp, composer, makePerson, newPerson, signInUi, unique } from "./helpers";

cleanUp();

const inBrowser = (page: Page, minutes: number) =>
  page.evaluate((offset) => {
    const date = new Date(Date.now() + offset * 60_000);
    return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
  }, minutes);

const stored = async (page: Page) =>
  ((await (await page.request.get("/api/v1/scheduled")).json()) as { items: { id: string; body: string; sendAt: string }[] }).items;

test("a scheduled message can be edited in the list: new text and a new time are kept by the server", async ({ browser }) => {
  const person = await makePerson();
  const { page, watch } = await newPerson(browser);
  await signInUi(page, person.email, person.password);

  const first = unique("draft one");
  await composer(page).fill(first);
  await page.getByRole("button", { name: "Send later" }).click();
  await page.getByLabel("Pick a date and time").fill(await inBrowser(page, 120));
  await page.getByRole("button", { name: "Set", exact: true }).click();
  await expect(page.getByText("Scheduled", { exact: true })).toBeVisible();

  await page.getByRole("button", { name: "Send later" }).click();
  await page.getByRole("button", { name: /Scheduled and reminders/ }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText(first)).toBeVisible();
  await dialog.getByRole("button", { name: "Edit" }).click();

  const second = unique("draft two");
  await dialog.getByLabel("Message text").fill(second);
  const newTime = await inBrowser(page, 300);
  await dialog.getByLabel("Send at").fill(newTime);
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  await expect(dialog.getByText(second)).toBeVisible();
  await expect(dialog.getByText(first)).toHaveCount(0);

  const [saved] = await stored(page);
  expect(saved.body).toBe(second);
  const expected = await page.evaluate((value) => new Date(value).toISOString(), newTime);
  expect(new Date(saved.sendAt).toISOString()).toBe(expected);

  // a time that has passed is explained, and nothing changes
  await dialog.getByRole("button", { name: "Edit" }).click();
  await dialog.getByLabel("Send at").fill(await inBrowser(page, -30));
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText(/Choose a time in the future/)).toBeVisible();
  expect((await stored(page))[0].body).toBe(second);
  expect(new Date((await stored(page))[0].sendAt).toISOString()).toBe(expected);
  // the only thing the browser reported is the refusal provoked on purpose above
  expect(watch.problems()).toEqual([expect.stringMatching(/^422 PATCH \/api\/v1\/scheduled\//)]);
});
