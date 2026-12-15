import { describe, expect, it } from "vitest";
import { patternProblem, scan, testPattern } from "@server/lib/dlp";

describe("custom patterns that try to stall the server", () => {
  it("get past the save-time check, which is why the run itself is time-limited", () => {
    expect(patternProblem("((a+))+$")).toBeNull();
    expect(patternProblem("(((a+)))+$")).toBeNull();
  });
  it("are cut off after the time limit, and count as a MATCH (failing closed: text built to stall a blocking rule must not get past it)", () => {
    const evil = "a".repeat(40) + "!";
    for (const pattern of ["((a+))+$", "(a|a)*$", "(a*)*b"]) {
      const started = Date.now();
      expect(testPattern(pattern, evil), pattern).toBe(true);
      expect(Date.now() - started, pattern).toBeLessThan(1_000);
    }
  });
  it("a stalled blocking rule blocks the message, and the rules after it are not run (a workspace's many stalling rules cost one time limit, not one each)", () => {
    const stalling = (n: number) => ({ id: `s${n}`, name: `stall${n}`, builtin: null, pattern: "((a+))+$", action: "block", enabled: true });
    const rules = [
      stalling(1), stalling(2), stalling(3), stalling(4), stalling(5),
      { id: "f", name: "flag-after", builtin: null, pattern: "never-matches-xyz", action: "flag", enabled: true },
      { id: "2", name: "word", builtin: null, pattern: "secret", action: "block", enabled: true },
    ] as Parameters<typeof scan>[0];
    const started = Date.now();
    const verdict = scan(rules, `${"a".repeat(40)}! the secret`);
    expect(verdict.block).toEqual(expect.arrayContaining(["stall1", "word"]));
    expect(verdict.flag).toEqual([]); // not run, and a flag-only rule that cannot be checked is skipped
    expect(Date.now() - started, "five stalling rules cost about one time limit").toBeLessThan(450);
  });
  it("a stalled flagging rule only flags: blocking rules after it run normally (one slow flag-only pattern must not block everyone's long messages)", () => {
    const rules = [
      { id: "1", name: "stall-flag", builtin: null, pattern: "((a+))+$", action: "flag", enabled: true },
      { id: "2", name: "other-block", builtin: null, pattern: "never-matches-xyz", action: "block", enabled: true },
      { id: "3", name: "word", builtin: null, pattern: "secret", action: "block", enabled: true },
    ] as Parameters<typeof scan>[0];
    expect(scan(rules, `${"a".repeat(40)}!`)).toEqual({ block: [], flag: ["stall-flag"] });
    expect(scan(rules, `${"a".repeat(40)}! secret`)).toEqual({ block: ["word"], flag: ["stall-flag"] });
  });
  it("refuse an alternation repeated without limit, which is the usual way to stall (a|a)*$, and allow the ordinary uses", () => {
    for (const pattern of ["(a|a)*$", "(a|aa)+$", "(x|y|z){2,}", "(?:a|b)*c"]) expect(patternProblem(pattern), pattern).not.toBeNull();
    for (const pattern of ["(AKIA|ASIA)[A-Z0-9]{16}", "(foo|bar){1,3}", "proj(ect)? x-\\d+", "\\b(secret|token)\\b"]) expect(patternProblem(pattern), pattern).toBeNull();
  });
  it("still match ordinary text, case-insensitively, and survive an invalid pattern", () => {
    expect(testPattern("proj(ect)? x-\\d+", "About PROJECT X-12 today")).toBe(true);
    expect(testPattern("proj(ect)? x-\\d+", "nothing here")).toBe(false);
    expect(testPattern("(unclosed", "text")).toBe(false);
  });
});
