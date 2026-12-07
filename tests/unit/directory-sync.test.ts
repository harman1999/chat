import { describe, expect, it } from "vitest";
import { looksLikeAMistake } from "@server/jobs/directory-sync";

describe("directory check safety stop", () => {
  it("lets a few departures through", () => {
    expect(looksLikeAMistake(1, 1)).toBe(false); // one person alone: cannot tell, and five are needed to suspect a mistake
    expect(looksLikeAMistake(10, 2)).toBe(false);
    expect(looksLikeAMistake(100, 4)).toBe(false);
    expect(looksLikeAMistake(100, 20)).toBe(false);
  });
  it("stops when a large share of the people looked up vanish at once", () => {
    expect(looksLikeAMistake(10, 10)).toBe(true);
    expect(looksLikeAMistake(20, 6)).toBe(true);
    expect(looksLikeAMistake(100, 30)).toBe(true);
  });
});
