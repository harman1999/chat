import { describe, expect, it } from "vitest";
import { MAX_POLL_OPTIONS, MIN_POLL_OPTIONS, parsePoll } from "../../src/lib/poll-parse";

const ok = (text: string) => {
  const result = parsePoll(text);
  if (!result.ok) throw new Error(`"${text}" was refused: ${result.reason}`);
  return result;
};
const refused = (text: string) => {
  const result = parsePoll(text);
  expect(result.ok, `"${text}" should have been refused`).toBe(false);
  return result.ok ? "" : result.reason;
};

describe("/poll: question and options, one per line", () => {
  it("reads the first line as the question and the rest as options", () => {
    expect(ok("What should we have for lunch?\nPizza\nTacos\nSushi")).toEqual({
      ok: true,
      question: "What should we have for lunch?",
      options: ["Pizza", "Tacos", "Sushi"],
    });
  });

  it("trims each line and drops blank ones", () => {
    expect(ok("  Question?  \n\n  A  \n  B  \n")).toEqual({
      ok: true,
      question: "Question?",
      options: ["A", "B"],
    });
  });

  it("refuses nothing at all", () => {
    expect(refused("")).toMatch(/at least/);
    expect(refused("   \n\n  ")).toMatch(/at least/);
  });

  it(`refuses fewer than ${MIN_POLL_OPTIONS} options`, () => {
    expect(refused("Question?")).toMatch(/at least 2 options/);
    expect(refused("Question?\nOnly one")).toMatch(/at least 2 options/);
  });

  it(`refuses more than ${MAX_POLL_OPTIONS} options`, () => {
    const manyOptions = Array.from({ length: MAX_POLL_OPTIONS + 1 }, (_, i) => `Option ${i + 1}`);
    expect(refused(["Question?", ...manyOptions].join("\n"))).toMatch(/at most 10/);
    // Exactly the max is fine.
    expect(ok(["Question?", ...manyOptions.slice(0, MAX_POLL_OPTIONS)].join("\n")).options).toHaveLength(MAX_POLL_OPTIONS);
  });

  it("refuses an option over 200 characters", () => {
    const tooLong = "x".repeat(201);
    expect(refused(`Question?\nA\n${tooLong}`)).toMatch(/too long for an option/);
    expect(ok(`Question?\nA\n${"x".repeat(200)}`).options[1]).toHaveLength(200);
  });

  it("refuses a question over 12000 characters", () => {
    expect(refused(`${"x".repeat(12_001)}\nA\nB`)).toMatch(/question is too long/);
  });
});
