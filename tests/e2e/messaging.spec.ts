import { expect, test } from "@playwright/test";
import { composer, makePerson, messageWith, newPerson, cleanUp, send, signInUi, unique } from "./helpers";

cleanUp();

test.describe("messages", () => {
  test("a sent message appears at once, empties the box, and is still there after a reload", async ({ browser }) => {
    const person = await makePerson();
    const { page, watch } = await newPerson(browser);
    await signInUi(page, person.email, person.password);
    const text = unique("hello");
    await send(page, text);
    await expect(messageWith(page, text)).toBeVisible();
    await expect(composer(page)).toHaveValue("");
    await page.reload();
    await expect(messageWith(page, text)).toBeVisible();
    watch.expectNone();
  });

  test("a sent message is on screen exactly once, at every moment: never a pending copy beside the real one", async ({ browser }) => {
    const person = await makePerson();
    const { page } = await newPerson(browser);
    await signInUi(page, person.email, person.password);
    const text = unique("once");
    // Record the most copies of this text that are ever on screen, from before the send until well after it.
    await page.evaluate((needle) => {
      const w = window as unknown as { __most: number };
      w.__most = 0;
      const count = () => [...document.querySelectorAll("article[data-message-id]")].filter((el) => el.textContent?.includes(needle)).length;
      new MutationObserver(() => { w.__most = Math.max(w.__most, count()); }).observe(document.body, { childList: true, subtree: true, characterData: true });
    }, text);
    await send(page, text);
    await expect(messageWith(page, text)).toHaveCount(1);
    await page.waitForTimeout(1_500);
    expect(await page.evaluate(() => (window as unknown as { __most: number }).__most)).toBe(1);
    expect(await page.locator('article[data-message-id^="pending_"]').count()).toBe(0);
  });

  test("a person in no channel is told so, instead of being left on a loading screen", async ({ browser }) => {
    const person = await makePerson("member", []);
    const { page, watch } = await newPerson(browser);
    await page.goto("/login");
    await page.getByLabel("Email address").fill(person.email);
    await page.getByLabel("Password").fill(person.password);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await page.waitForURL(/\/workspace/);
    await expect(page.getByText("You are not in any channels yet")).toBeVisible();
    await expect(page.getByRole("button", { name: "Add channels" }).or(page.getByText("Add channels")).first()).toBeVisible();
    watch.expectNone();
  });

  test("Shift+Enter makes a new line instead of sending; an empty message is not sent", async ({ browser }) => {
    const person = await makePerson();
    const { page } = await newPerson(browser);
    await signInUi(page, person.email, person.password);
    // Count only once the message list has loaded: before that it shows a skeleton, so a count would read 0 and then
    // jump when the history arrives.
    await expect(page.getByRole("log")).toBeVisible();
    const before = await page.locator("article[data-message-id]").count();
    await composer(page).fill("first line");
    await composer(page).press("Shift+Enter");
    await composer(page).pressSequentially("second line");
    await expect(composer(page)).toHaveValue("first line\nsecond line");
    expect(await page.locator("article[data-message-id]").count()).toBe(before);
    await composer(page).fill("   ");
    await composer(page).press("Enter");
    await page.waitForTimeout(500);
    expect(await page.locator("article[data-message-id]").count()).toBe(before);
  });

  test("a message reaches the other person's screen live, without a reload, and so does 'is typing'", async ({ browser }) => {
    const [alice, bob] = [await makePerson(), await makePerson()];
    const [a, b] = [await newPerson(browser), await newPerson(browser)];
    await signInUi(a.page, alice.email, alice.password);
    await signInUi(b.page, bob.email, bob.password);

    await b.page.getByPlaceholder("Type a message...").pressSequentially("typing something", { delay: 60 });
    await expect(a.page.getByText(`${bob.name} is typing`)).toBeVisible();

    const text = unique("live");
    await send(b.page, text);
    await expect(messageWith(a.page, text)).toBeVisible();
    // Alice replies; Bob sees it the same way.
    const reply = unique("reply");
    await send(a.page, reply);
    await expect(messageWith(b.page, reply)).toBeVisible();
    // And the typing notice is gone once the message was sent.
    await expect(a.page.getByText(`${bob.name} is typing`)).toHaveCount(0);
    a.watch.expectNone();
    b.watch.expectNone();
  });

  test("the sidebar shows who is online, from the live connection", async ({ browser }) => {
    const person = await makePerson();
    const { page } = await newPerson(browser);
    await signInUi(page, person.email, person.password);
    await expect(page.getByRole("button", { name: new RegExp(`Account menu for ${person.name}, Online`) })).toBeVisible();
  });

  test("someone coming online or leaving is shown at once, without the people list being fetched again", async ({ browser }) => {
    const alice = await makePerson();
    const bob = await makePerson();
    const a = await newPerson(browser);
    await signInUi(a.page, alice.email, alice.password);
    // (on a wide screen the details panel, with the members, is already open)
    const bobsRow = a.page.getByRole("listitem").filter({ hasText: bob.name });
    await expect(bobsRow).toBeVisible();
    await expect(bobsRow.getByText("Offline")).toBeAttached();

    const asked: string[] = [];
    a.page.on("request", (request) => {
      const path = new URL(request.url()).pathname;
      if (request.method() === "GET" && /^\/api\/v1\/(users|channels\/[^/]+\/members)$/.test(path)) asked.push(path);
    });
    const b = await newPerson(browser);
    await signInUi(b.page, bob.email, bob.password);
    await expect(bobsRow.getByText("Online")).toBeAttached();
    await b.page.context().close();
    await expect(bobsRow.getByText("Offline")).toBeAttached({ timeout: 15_000 });
    expect(asked, "coming and going is applied in place; nothing is fetched again").toEqual([]);
  });

  test("markup in a message is shown as text: nothing runs, no tag is built, links cannot be javascript:", async ({ browser }) => {
    const person = await makePerson();
    const { page, watch } = await newPerson(browser);
    await signInUi(page, person.email, person.password);
    const tag = unique("x");
    const attacks = [
      `<img src=x onerror="window.__pwned='img'"> ${tag}-img`,
      `<script>window.__pwned='script'</script> ${tag}-script`,
      `<svg onload="window.__pwned='svg'"></svg> ${tag}-svg`,
      `[click me](javascript:window.__pwned='link') ${tag}-link`,
      `<a href="javascript:window.__pwned='a'">x</a> ${tag}-a`,
      `<iframe src="javascript:window.__pwned='frame'"></iframe> ${tag}-frame`,
    ];
    for (const attack of attacks) await send(page, attack);
    await expect(messageWith(page, `${tag}-frame`)).toBeVisible();

    expect(await page.evaluate(() => (window as unknown as { __pwned?: string }).__pwned)).toBeUndefined();
    const list = page.locator("article[data-message-id]");
    // No element was built from the text.
    expect(await list.locator("script, iframe, svg[onload], img[onerror]").count()).toBe(0);
    for (const href of await list.locator("a").evaluateAll((links) => links.map((link) => link.getAttribute("href") ?? ""))) {
      expect(href.toLowerCase().replace(/\s/g, "")).not.toMatch(/^javascript:/);
    }
    // The tags are visible to the reader as the characters they typed.
    await expect(messageWith(page, `${tag}-img`)).toContainText("<img");
    // A click on the link text, if there is a link, still runs nothing.
    const link = messageWith(page, `${tag}-link`).getByText("click me");
    if (await link.count()) await link.click({ trial: false }).catch(() => undefined);
    expect(await page.evaluate(() => (window as unknown as { __pwned?: string }).__pwned)).toBeUndefined();
    watch.expectNone();
  });

  test("a very long message and a long unbroken word do not break the layout", async ({ browser }) => {
    const person = await makePerson();
    const { page } = await newPerson(browser);
    await signInUi(page, person.email, person.password);
    const tag = unique("long");
    await send(page, `${tag} ${"x".repeat(600)}`);
    await send(page, `${tag}-words ${"word ".repeat(400)}`);
    await expect(messageWith(page, `${tag}-words`)).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(1);
  });
});
