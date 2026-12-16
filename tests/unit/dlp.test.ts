import { describe, expect, it } from "vitest";
import { BUILTINS, luhn, patternProblem, scan, type DlpRule } from "@server/lib/dlp";

const rule = (over: Partial<DlpRule>): DlpRule => ({ id: "r", name: "n", builtin: null, pattern: null, action: "block", enabled: true, ...over });

describe("card numbers", () => {
  it("accepts real-looking numbers in the usual layouts, and nothing that fails the check digit", () => {
    expect(luhn("4242424242424242")).toBe(true);
    expect(BUILTINS.credit_card.test("pay with 4242 4242 4242 4242 please")).toBe(true);
    expect(BUILTINS.credit_card.test("card 4242-4242-4242-4242")).toBe(true);
    expect(BUILTINS.credit_card.test("order 4242424242424241")).toBe(false);
    expect(BUILTINS.credit_card.test("ticket 1234567890123")).toBe(false);
    expect(BUILTINS.credit_card.test("call 555 0100 on 12 March")).toBe(false);
  });
});

describe("other built-in detectors", () => {
  it("recognise their own shapes and leave ordinary text alone", () => {
    expect(BUILTINS.us_ssn.test("ssn 123-45-6789")).toBe(true);
    expect(BUILTINS.us_ssn.test("ssn 000-12-3456")).toBe(false);
    expect(BUILTINS.us_ssn.test("2026-12-07")).toBe(false);
    expect(BUILTINS.aws_access_key.test("key AKIAIOSFODNN7EXAMPLE")).toBe(true);
    expect(BUILTINS.aws_access_key.test("AKIA is a prefix")).toBe(false);
    expect(BUILTINS.private_key.test("-----BEGIN RSA PRIVATE KEY-----\nabc")).toBe(true);
    expect(BUILTINS.private_key.test("-----BEGIN PUBLIC KEY-----")).toBe(false);
    expect(BUILTINS.api_token.test(`token ghp_${"a".repeat(36)}`)).toBe(true);
    expect(BUILTINS.api_token.test("ghp_short")).toBe(false);
  });
});

describe("custom patterns", () => {
  it("refuse the shapes that can hang the server, and the invalid", () => {
    expect(patternProblem("project-[a-z]+")).toBeNull();
    expect(patternProblem("(a+)+$")).not.toBeNull();
    expect(patternProblem("(a*)*b")).not.toBeNull();
    expect(patternProblem("(a|b+){2,}")).not.toBeNull();
    expect(patternProblem("(a)\\1")).not.toBeNull();
    expect(patternProblem("[unclosed")).not.toBeNull();
    expect(patternProblem("")).not.toBeNull();
    expect(patternProblem("x".repeat(201))).not.toBeNull();
  });
});

describe("scanning", () => {
  it("sorts matches by action, skips disabled rules, and survives a pattern that no longer compiles", () => {
    const rules = [
      rule({ name: "cards", builtin: "credit_card", action: "block" }),
      rule({ name: "codename", pattern: "falcon", action: "flag" }),
      rule({ name: "off", pattern: "falcon", action: "block", enabled: false }),
      rule({ name: "broken", pattern: "[", action: "block" }),
    ];
    expect(scan(rules, "falcon and 4242424242424242")).toEqual({ block: ["cards"], flag: ["codename"] });
    expect(scan(rules, "Falcon")).toEqual({ block: [], flag: ["codename"] });
    expect(scan(rules, "nothing here")).toEqual({ block: [], flag: [] });
  });
});
