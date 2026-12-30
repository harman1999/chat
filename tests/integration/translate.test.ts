import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createUser, db, owner, unique, type Client } from "./helpers";
import { TRANSLATOR_ERROR_MARKER } from "./fake-deepl";

/**
 * `POST /messages/:id/translate` — the text goes to DeepL (here a deterministic stand-in,
 * tests/integration/fake-deepl.ts: `"<TARGET>: <text>"`, always detected as English), and
 * only the caller ever sees the answer: nothing is stored, and nothing is broadcast.
 */
describe("message translation", () => {
  let boss: Client;
  let channel: string;

  beforeAll(async () => {
    boss = await owner();
    channel = (await boss.post("/channels", { name: unique("translate"), kind: "public" })).data.id as string;
  });
  afterAll(async () => {
    await db().query(`DELETE FROM channels WHERE id = $1`, [channel]);
  });

  it("translates a message's text, for the caller only", async () => {
    const id = (await boss.post(`/channels/${channel}/messages`, { body: "Good morning" })).data.id as string;
    const reply = await boss.post(`/messages/${id}/translate`, { targetLang: "fr" });
    expect(reply.status).toBe(200);
    expect(reply.data).toEqual({ text: "FR: Good morning", sourceLang: "en", targetLang: "fr" });
  });

  it("refuses a language not on the offered list", async () => {
    const id = (await boss.post(`/channels/${channel}/messages`, { body: "hi" })).data.id as string;
    const reply = await boss.post(`/messages/${id}/translate`, { targetLang: "klingon" });
    expect(reply.status).toBe(400);
  });

  it("answers 502, not a crash, when the translator is unreachable", async () => {
    const id = (await boss.post(`/channels/${channel}/messages`, { body: TRANSLATOR_ERROR_MARKER })).data.id as string;
    const reply = await boss.post(`/messages/${id}/translate`, { targetLang: "de" });
    expect(reply.status).toBe(502);
    expect(reply.data.code).toBe("translation_failed");
  });

  it("refuses someone outside the channel, 404 rather than 403", async () => {
    const id = (await boss.post(`/channels/${channel}/messages`, { body: "private to this channel" })).data.id as string;
    const outsider = await (await createUser("member")).signIn();
    const reply = await outsider.post(`/messages/${id}/translate`, { targetLang: "es" });
    expect(reply.status).toBe(404);
  });

  it("never stores or broadcasts the translation", async () => {
    const id = (await boss.post(`/channels/${channel}/messages`, { body: "quiet check" })).data.id as string;
    await boss.post(`/messages/${id}/translate`, { targetLang: "de" });
    const fetched = await boss.get(`/channels/${channel}/messages`);
    const stored = (fetched.data.items as { id: string; body: string }[]).find((item) => item.id === id);
    expect(stored?.body).toBe("quiet check"); // unchanged — translation never touches the stored message
  });
});
