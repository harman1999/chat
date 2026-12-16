import { spawnSync } from "node:child_process";
import { createCipheriv, randomBytes, scryptSync } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { keyIdOf } from "@server/lib/secrets";
import { base32Decode, hotp } from "@server/lib/totp";
import { api, clearSecurityCounters, createUser, db } from "./helpers";

const CURRENT = process.env.ENCRYPTION_SECRET as string; // what the app under test runs with
const NEW = "rotated-secret-rotated-secret-rotated-0001";
const nowStep = () => Math.floor(Date.now() / 1000 / 30);

/** Runs the real script against the test database with the given keys. */
function rotate(current: string, previous: string[], ...flags: string[]) {
  const run = spawnSync("npx", ["tsx", "scripts/rotate-secrets.ts", ...flags], {
    env: { ...process.env, ENCRYPTION_SECRET: current, ENCRYPTION_SECRET_PREVIOUS: previous.join(",") },
    encoding: "utf8",
    timeout: 120_000,
  });
  return { code: run.status, out: `${run.stdout}${run.stderr}` };
}
const stored = async (userId: string) => (await db().query(`SELECT secret_enc FROM user_totp WHERE user_id = $1`, [userId])).rows[0].secret_enc as string;

/** What the app wrote before key ids existed. */
function legacyV1(secret: string, plaintext: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", scryptSync(secret, "helix-integration-secrets", 32), iv);
  const data = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), data.toString("base64url")].join(".");
}

describe("rotating ENCRYPTION_SECRET with scripts/rotate-secrets", () => {
  afterAll(clearSecurityCounters);

  it("re-encrypts to the new key and back, reads old formats, and leaves unreadable values alone", async () => {
    // A person with two-factor on (stored by the running app, with the current key).
    const user = await createUser("member");
    const client = await user.signIn();
    const setup = await client.post("/users/me/two-factor/setup", { password: user.password });
    const secret = setup.data.secret as string;
    const step = nowStep();
    expect((await client.post("/users/me/two-factor/enable", { code: hotp(base32Decode(secret), step) })).status).toBe(200);
    expect((await stored(user.id)).startsWith(`v2.${keyIdOf(CURRENT)}.`)).toBe(true);

    // Make it a pre-rotation (v1) value, as an old installation would hold.
    await db().query(`UPDATE user_totp SET secret_enc = $2 WHERE user_id = $1`, [user.id, legacyV1(CURRENT, secret)]);

    // Report only: nothing changes.
    const dry = rotate(CURRENT, [], "");
    expect(dry.code, dry.out).toBe(0);
    expect(dry.out).toMatch(/Needing re-encryption: [1-9]/);
    expect((await stored(user.id)).startsWith("v1.")).toBe(true);

    // To the new key (old one kept as previous).
    const toNew = rotate(NEW, [CURRENT], "--apply");
    expect(toNew.code, toNew.out).toBe(0);
    expect(await stored(user.id)).toMatch(new RegExp(`^v2\\.${keyIdOf(NEW)}\\.`));
    expect(toNew.out).toMatch(/Everything stored is on the current key/);
    // Idempotent.
    expect(rotate(NEW, [CURRENT], "--apply").out).toMatch(/Re-encrypted now: 0/);

    // A value nothing can read is reported, left exactly as it was, and fails the run.
    const junk = `v2.${keyIdOf("some-other-secret-nobody-has-anymore")}.AAAA.BBBB.CCCC`;
    const other = await createUser("member");
    await db().query(`INSERT INTO user_totp (user_id, secret_enc, last_step) VALUES ($1, $2, 0)`, [other.id, junk]);
    const bad = rotate(NEW, [CURRENT], "--apply");
    expect(bad.code).toBe(1);
    expect(bad.out).toContain(`user_totp.secret_enc (user_id=${other.id})`);
    expect(await stored(other.id)).toBe(junk);
    await db().query(`DELETE FROM user_totp WHERE user_id = $1`, [other.id]);

    // Back to the key the running app uses: the app can read it again, and the person signs in.
    const back = rotate(CURRENT, [NEW], "--apply");
    expect(back.code, back.out).toBe(0);
    expect(await stored(user.id)).toMatch(new RegExp(`^v2\\.${keyIdOf(CURRENT)}\\.`));
    const login = await api("POST", "/auth/login", { body: { email: user.email, password: user.password }, ip: user.ip });
    expect(login.data.code).toBe("two_factor_required");
    const verified = await api("POST", "/auth/two-factor/verify", { body: { challenge: login.data.challenge, code: hotp(base32Decode(secret), step + 1) }, ip: user.ip });
    expect(verified.status, JSON.stringify(verified.data)).toBe(200);
  }, 300_000);
});
