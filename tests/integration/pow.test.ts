import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { solve } from "@server/lib/pow-solve";
import { api, clearAddressLimits, clearSecurityCounters, createUser, newIp, unique } from "./helpers";

/** What the server is set to for these tests (scripts/test-integration.sh). */
const MIN = Number(process.env.POW_MIN_BITS ?? 16);
/** A sign-in the way a browser makes it: answers any puzzle asked. */
const solving = (email: string, password: string, ip: string) => api("POST", "/auth/login", { body: { email, password }, ip });
const attempt = (email: string, password: string, ip = newIp(), extra: Record<string, unknown> = {}) =>
  api("POST", "/auth/login", { body: { email, password, ...extra }, ip, solvePow: false });

describe("the check after repeated wrong passwords", () => {
  beforeEach(async () => {
    await clearSecurityCounters();
    await clearAddressLimits();
  });
  afterAll(async () => {
    await clearSecurityCounters();
    await clearAddressLimits();
  });

  it("is not asked of someone who types a few wrong passwords (fewer than three)", async () => {
    const user = await createUser("member");
    for (let i = 0; i < 2; i++) expect((await attempt(user.email, "wrong-password-1")).status).toBe(401);
    expect((await attempt(user.email, user.password)).status).toBe(200);
  });

  describe("an account with three wrong passwords", () => {
    it("must answer a puzzle before any password is checked — even the right one", async () => {
      const user = await createUser("member");
      for (let i = 0; i < 3; i++) await attempt(user.email, "wrong-password-1");
      const asked = await attempt(user.email, user.password);
      expect(asked.status).toBe(428);
      expect(asked.data).toMatchObject({ code: "challenge_required", challenge: { bits: MIN } });
      expect(asked.cookie).toBe("");
    });

    it("lets them in with the answer, and the answer works once", async () => {
      const user = await createUser("member");
      for (let i = 0; i < 3; i++) await attempt(user.email, "wrong-password-1");
      const asked = (await attempt(user.email, user.password)).data.challenge;
      const pow = { id: asked.id, nonce: solve(asked) };
      const ok = await attempt(user.email, user.password, newIp(), { pow });
      expect(ok.status).toBe(200);
      expect(ok.cookie).not.toBe("");

      // Success clears the count for this account, so the next sign-in is ordinary...
      expect((await attempt(user.email, user.password)).status).toBe(200);
      // ...and the same answer cannot be reused.
      for (let i = 0; i < 3; i++) await attempt(user.email, "wrong-password-1");
      expect((await attempt(user.email, user.password, newIp(), { pow })).status).toBe(428);
    });

    it("refuses a wrong, malformed or missing answer without checking the password, and asks again", async () => {
      const user = await createUser("member");
      for (let i = 0; i < 3; i++) await attempt(user.email, "wrong-password-1");
      const asked = (await attempt(user.email, user.password)).data.challenge;
      for (const pow of [{ id: asked.id, nonce: "0" }, { id: "nope", nonce: "1" }, { id: asked.id, nonce: "abc" }, { id: asked.id, nonce: "1".repeat(40) }]) {
        const reply = await attempt(user.email, user.password, newIp(), { pow });
        expect([400, 428], JSON.stringify(pow)).toContain(reply.status); // too long to be an answer at all: refused outright
        expect(reply.cookie).toBe("");
      }
    });

    it("still counts wrong passwords that come with a correct answer", async () => {
      const user = await createUser("member");
      for (let i = 0; i < 3; i++) await attempt(user.email, "wrong-password-1");
      const asked = (await attempt(user.email, "x")).data.challenge;
      const wrong = await attempt(user.email, "wrong-password-2", newIp(), { pow: { id: asked.id, nonce: solve(asked) } });
      expect(wrong.status).toBe(401);
      expect((await attempt(user.email, user.password)).data.challenge.bits).toBe(MIN); // the fourth failure: 3 → still the first size
    });
  });

  it("asks just the same for an address that has no account, so it reveals nothing", async () => {
    const nobody = `${unique("nobody")}@test.helix.invalid`;
    for (let i = 0; i < 3; i++) expect((await attempt(nobody, "wrong-password-1")).status).toBe(401);
    expect((await attempt(nobody, "wrong-password-1")).status).toBe(428);
  });

  it("is asked of a network address only after many failures (an office shares one), whichever account is tried", async () => {
    const ip = newIp();
    // A few typos from one shared address, even a dozen, never put a puzzle in front of colleagues.
    for (let i = 0; i < 12; i++) await attempt(`${unique("a")}@test.helix.invalid`, "wrong-password-1", ip);
    const colleague = await createUser("member");
    expect((await attempt(colleague.email, colleague.password, ip)).status).toBe(200);
    // Many failures in a row are a different matter.
    for (let i = 0; i < 25; i++) await attempt(`${unique("a")}@test.helix.invalid`, "wrong-password-1", ip);
    const other = await createUser("member");
    expect((await attempt(other.email, other.password, ip)).status).toBe(428); // a different, innocent account — same network
    expect((await attempt(other.email, other.password)).status).toBe(200); // from elsewhere: nothing asked
  });

  it("gets harder with more failures", async () => {
    const ip = newIp();
    for (let i = 0; i < 25; i++) await attempt(`${unique("b")}@test.helix.invalid`, "wrong-password-1", ip);
    // An attacker who keeps answering the puzzles keeps failing, and each failure raises the price.
    for (let i = 0; i < 4; i++) await solving(`${unique("b")}@test.helix.invalid`, "wrong-password-1", ip);
    const asked = await attempt(`${unique("c")}@test.helix.invalid`, "x", ip);
    expect(asked.data.challenge.bits).toBe(MIN + 2);
  });
});
