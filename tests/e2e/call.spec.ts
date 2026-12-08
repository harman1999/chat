import { expect, test, type Page } from "@playwright/test";
import { cleanUp, makePerson, newPerson, signInUi } from "./helpers";

cleanUp();

/** What this page is receiving from other people: one entry per remote stream, with how many live audio and video tracks it has. */
const received = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLVideoElement>("aside[aria-label='Call'] video")]
      .filter((video) => !video.muted && video.srcObject instanceof MediaStream)
      .map((video) => {
        const stream = video.srcObject as MediaStream;
        return { audio: stream.getAudioTracks().filter((t) => t.readyState === "live").length, video: stream.getVideoTracks().filter((t) => t.readyState === "live").length, width: video.videoWidth };
      }),
  );

test.describe("calls", () => {
  test("two people talk: one starts a call, the other sees it and joins, they hear each other, then add a camera and a screen, and leave", async ({ browser }) => {
    const [alice, bob] = [await makePerson(), await makePerson()];
    const [a, b] = [await newPerson(browser), await newPerson(browser)];
    await signInUi(a.page, alice.email, alice.password);
    await signInUi(b.page, bob.email, bob.password);

    await a.page.getByRole("button", { name: "Start a call" }).click();
    await expect(a.page.getByRole("complementary", { name: "Call" })).toBeVisible();
    // Bob is told someone is in the call without doing anything.
    await expect(b.page.getByRole("button", { name: "Join the call (1 in it)" })).toBeVisible();
    await b.page.getByRole("button", { name: "Join the call (1 in it)" }).click();

    // Each receives the other's sound.
    await expect(a.page.getByRole("complementary", { name: "Call" })).toHaveAttribute("data-peers", "1");
    await expect(b.page.getByRole("complementary", { name: "Call" })).toHaveAttribute("data-peers", "1");
    await expect.poll(async () => (await received(a.page)).filter((s) => s.audio > 0).length).toBe(1);
    await expect.poll(async () => (await received(b.page)).filter((s) => s.audio > 0).length).toBe(1);
    await expect(b.page.getByRole("button", { name: "Leave the call" })).toBeVisible();

    // Bob turns his camera on: Alice receives a picture.
    await b.page.getByRole("button", { name: "Turn camera on" }).click();
    await expect.poll(async () => (await received(a.page)).some((s) => s.video > 0 && s.width > 0)).toBe(true);

    // Alice shares her screen: Bob receives it as a separate stream with pictures and no sound.
    await a.page.getByRole("button", { name: "Share screen" }).click();
    await expect.poll(async () => (await received(b.page)).some((s) => s.audio === 0 && s.video > 0), { timeout: 15_000 }).toBe(true);
    await a.page.getByRole("button", { name: "Stop sharing screen" }).click();
    await expect.poll(async () => (await received(b.page)).some((s) => s.audio === 0 && s.video > 0)).toBe(false);

    // Muting shows on the button; leaving takes her out for Bob.
    await a.page.getByRole("button", { name: "Mute", exact: true }).click();
    await expect(a.page.getByRole("button", { name: "Unmute" })).toBeVisible();
    await a.page.getByRole("button", { name: "Leave call" }).click();
    await expect(a.page.getByRole("complementary", { name: "Call" })).toHaveCount(0);
    await expect(b.page.getByRole("button", { name: "Leave the call" })).toBeVisible();
    await expect.poll(async () => (await received(b.page)).length).toBe(0);
    await expect(b.page.getByRole("complementary", { name: "Call" })).toHaveAttribute("data-peers", "0"); // her connection was closed, not just hidden
    await b.page.getByRole("button", { name: "Leave call" }).click();
    await expect(a.page.getByRole("button", { name: "Start a call" })).toBeVisible();
  });

  test("closing the tab takes someone out of the call", async ({ browser }) => {
    const [alice, bob] = [await makePerson(), await makePerson()];
    const [a, b] = [await newPerson(browser), await newPerson(browser)];
    await signInUi(a.page, alice.email, alice.password);
    await signInUi(b.page, bob.email, bob.password);
    await a.page.getByRole("button", { name: "Start a call" }).click();
    await expect(b.page.getByRole("button", { name: "Join the call (1 in it)" })).toBeVisible();
    await a.page.close();
    await expect(b.page.getByRole("button", { name: "Start a call" })).toBeVisible();
  });
});
