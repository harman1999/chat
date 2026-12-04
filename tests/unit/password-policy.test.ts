import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { checkPassword, isBreached, weakness } from "@server/lib/password-policy";

describe("password policy (offline)", () => {
  it.each([
    "Password123456!", "P@ssw0rd2024!!", "Welcome2024!!!!", "qwertyuiop1234", "iloveyou123456", "Admin@123456789", "letmein-letmein-1",
    "changeme-changeme", "Summer2024Summer", "Helix-Chat-2024!", "passwordpassword", "Qwerty!Qwerty!99", "hunter2hunter2",
    "correct-horse-battery-staple",
  ])("refuses a common word dressed up: %s", (password) => {
    expect(weakness(password)).toBe("common");
  });

  it.each([
    ["123456789012", "pattern"], ["000000000000", "pattern"], ["abcdefghijkl", "pattern"], ["qwertyuiopas", "pattern"],
    ["aaaaaaaaaaaaa", "pattern"], ["121212121212", "pattern"], ["987654321098", "pattern"], ["19850315123456", "pattern"],
  ] as const)("refuses a run, repeat or all-digit password: %s", (password, why) => {
    expect(weakness(password)).toBe(why);
  });

  it("refuses a password made from the person's own name or email, with little added", () => {
    expect(weakness("harman.singh-2024!", { email: "harman.singh@northwind.io" })).toBe("personal");
    expect(weakness("Singh!Harman77", { name: "Harman Singh" })).toBe("personal");
    // …but a long password that merely contains a short name is fine.
    expect(weakness("blue-giraffe-sings-harman-at-dawn-7", { name: "Harman Singh" })).toBeNull();
    expect(weakness("blue-giraffe-sings-at-dawn-7", { name: "Al Li" })).toBeNull(); // short name parts are ignored
  });

  it.each([
    "correct-horse-battery-flamingo-9x", "my-dog-rex-ate-the-red-sock-2", "T7v!kq9-Zm2#pL4x", "blue giraffe quietly sings at dawn",
    "a-brand-new-password-9", "owner-test-password-1", "unlocked-by-reset-1", "tr0ub4dor&3-x9Q",
  ])("accepts a good password or passphrase: %s", (password) => {
    expect(weakness(password, { email: "someone@example.com", name: "Some One" })).toBeNull();
  });
});

describe("breach list lookup (Have I Been Pwned range service)", () => {
  const sha1 = (text: string) => createHash("sha1").update(text).digest("hex").toUpperCase();
  const rangeFor = (password: string, count: number) => {
    const hash = sha1(password);
    return `${hash.slice(5)}:${count}\nAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA:0\n0000000000000000000000000000000000A:12`;
  };
  const reply = (body: string, status = 200) => vi.fn(async () => new Response(body, { status })) as unknown as typeof fetch;
  afterEach(() => vi.unstubAllEnvs());

  it("sends only the first five characters of the SHA-1, with padding asked for", async () => {
    const fetchSpy = reply(rangeFor("some-leaked-password-1", 5));
    await isBreached("some-leaked-password-1", fetchSpy);
    const [url, init] = (fetchSpy as unknown as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`https://api.pwnedpasswords.com/range/${sha1("some-leaked-password-1").slice(0, 5)}`);
    expect(url).not.toContain(sha1("some-leaked-password-1").slice(5));
    expect((init.headers as Record<string, string>)["Add-Padding"]).toBe("true");
    expect(JSON.stringify(init)).not.toContain("some-leaked-password-1");
  });

  it("finds a breached password, ignores padding rows (count 0), and misses an unlisted one", async () => {
    expect(await isBreached("some-leaked-password-1", reply(rangeFor("some-leaked-password-1", 5)))).toBe(true);
    expect(await isBreached("some-leaked-password-1", reply(rangeFor("some-leaked-password-1", 0)))).toBe(false); // padding only
    expect(await isBreached("never-seen-before-xq93-1", reply(rangeFor("some-leaked-password-1", 5)))).toBe(false);
  });

  it("is only used when switched on, and an unreachable service never blocks a password", async () => {
    const fetchSpy = reply(rangeFor("a-perfectly-fine-phrase-7", 99));
    expect(await checkPassword("a-perfectly-fine-phrase-7", {}, fetchSpy)).toBeNull(); // off by default: not even asked
    expect(fetchSpy).not.toHaveBeenCalled();

    vi.stubEnv("PASSWORD_BREACH_CHECK", "hibp");
    expect(await checkPassword("a-perfectly-fine-phrase-7", {}, fetchSpy)).toBe("breached");
    expect(await checkPassword("a-perfectly-fine-phrase-7", {}, reply("", 503))).toBeNull(); // service error: accepted
    const down = vi.fn(async () => { throw new Error("network down"); }) as unknown as typeof fetch;
    expect(await checkPassword("a-perfectly-fine-phrase-7", {}, down)).toBeNull();
    // The offline rules still apply first, with no network call at all.
    const unused = reply("");
    expect(await checkPassword("Password123456!", {}, unused)).toBe("common");
    expect(unused).not.toHaveBeenCalled();
  });
});
