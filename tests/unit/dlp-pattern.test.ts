import { describe, expect, it } from "vitest";
import { patternProblem, scan, testPattern } from "@server/lib/dlp";

describe("custom patterns that try to stall the server", () => {
  it("get past the save-time check, which is why the run itself is time-limited", () => {
    expect(patternProblem("((a+))+$")).toBeNull();
    expect(patternProblem("(a|a)*$")).toBeNull();
  });
  it("are cut off after the time limit, and count as no match", () => {
    const evil = "a".repeat(40) + "!";
    for (const pattern of ["((a+))+$", "(a|a)*$", "(a*)*b"]) {
      const started = Date.now();
      expect(testPattern(pattern, evil), pattern).toBe(false);
      expect(Date.now() - started, pattern).toBeLessThan(1_000);
    }
  });
  it("a stalled rule does not stop the others from working", () => {
    const rules = [
      { id: "1", name: "stall", builtin: null, pattern: "((a+))+$", action: "block", enabled: true },
      { id: "2", name: "word", builtin: null, pattern: "secret", action: "block", enabled: true },
    ] as Parameters<typeof scan>[0];
    const started = Date.now();
    expect(scan(rules, `${"a".repeat(40)}! the secret`).block).toEqual(["word"]);
    expect(Date.now() - started).toBeLessThan(1_500);
  });
  it("still match ordinary text, case-insensitively, and survive an invalid pattern", () => {
    expect(testPattern("proj(ect)? x-\\d+", "About PROJECT X-12 today")).toBe(true);
    expect(testPattern("proj(ect)? x-\\d+", "nothing here")).toBe(false);
    expect(testPattern("(unclosed", "text")).toBe(false);
  });
});
