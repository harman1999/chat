import { describe, expect, it } from "vitest";
import { bucketKey, LOGIN_ACCOUNT_RULE, LOGIN_IP_RULE, TWO_FACTOR_ACCOUNT_RULE } from "@server/lib/rate-limit";

describe("rate-limit rules", () => {
  it("lock an account after exactly ten failures in fifteen minutes", () => {
    expect(LOGIN_ACCOUNT_RULE.limit).toBe(10);
    expect(LOGIN_ACCOUNT_RULE.windowSeconds).toBe(900);
  });

  it("keep the per-address limit loose enough for an office behind one address", () => {
    expect(LOGIN_IP_RULE.limit).toBeGreaterThanOrEqual(100);
    expect(LOGIN_IP_RULE.scope).toBe("ip");
  });

  it("limit second-factor guessing per account, across every challenge", () => {
    expect(TWO_FACTOR_ACCOUNT_RULE.limit).toBeLessThanOrEqual(10);
    expect(TWO_FACTOR_ACCOUNT_RULE.windowSeconds).toBeGreaterThanOrEqual(600);
  });

  it("spell a bucket's key in one place", () => {
    expect(bucketKey(LOGIN_ACCOUNT_RULE, "account:a@b.co")).toBe("ratelimit:login:account:account:a@b.co");
    expect(bucketKey({ limit: 1, windowSeconds: 1 }, "x")).toBe("ratelimit:default:x");
  });
});
