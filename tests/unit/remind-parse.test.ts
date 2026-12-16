import { describe, expect, it } from "vitest";
import { parseRemind } from "../../src/lib/remind-parse";

// Wednesday 9 December 2026, 10:00 in whatever zone the tests run in: every expectation is built the same way.
const NOW = new Date(2026, 11, 9, 10, 0, 0, 0);
const at = (y: number, m: number, d: number, h = 0, min = 0) => new Date(y, m - 1, d, h, min, 0, 0).getTime();
const ok = (text: string) => {
  const result = parseRemind(text, NOW);
  if (!result.ok) throw new Error(`"${text}" was refused: ${result.reason}`);
  return { at: result.at.getTime(), note: result.note };
};
const refused = (text: string) => {
  const result = parseRemind(text, NOW);
  expect(result.ok, `"${text}" should have been refused`).toBe(false);
  return result.ok ? "" : result.reason;
};

describe("/remind: a time from now", () => {
  it("reads minutes, hours, days and weeks, in digits or words", () => {
    expect(ok("in 20 minutes call Anna")).toEqual({ at: NOW.getTime() + 20 * 60_000, note: "call Anna" });
    expect(ok("in 2 hours to call Anna").at).toBe(NOW.getTime() + 2 * 3_600_000);
    expect(ok("in an hour stretch").at).toBe(NOW.getTime() + 3_600_000);
    expect(ok("in half an hour tea").at).toBe(NOW.getTime() + 30 * 60_000);
    expect(ok("in 3 days renew").at).toBe(NOW.getTime() + 3 * 86_400_000);
    expect(ok("in a week review").at).toBe(NOW.getTime() + 7 * 86_400_000);
    expect(ok("in 5 mins x").at).toBe(NOW.getTime() + 5 * 60_000);
  });
});

describe("/remind: a day, and maybe a time", () => {
  it("tomorrow, with and without a time (9:00 when none is given)", () => {
    expect(ok("tomorrow send the report")).toEqual({ at: at(2026, 12, 10, 9), note: "send the report" });
    expect(ok("tomorrow at 9 send the report").at).toBe(at(2026, 12, 10, 9));
    expect(ok("tomorrow at 9:30am call").at).toBe(at(2026, 12, 10, 9, 30));
    expect(ok("tomorrow 5pm call").at).toBe(at(2026, 12, 10, 17));
    expect(ok("tomorrow at 14:45 call").at).toBe(at(2026, 12, 10, 14, 45));
  });
  it("today and tonight", () => {
    expect(ok("today at 17:00 pay").at).toBe(at(2026, 12, 9, 17));
    expect(ok("tonight water the plants").at).toBe(at(2026, 12, 9, 20));
    expect(ok("today at noon lunch").at).toBe(at(2026, 12, 9, 12));
  });
  it("a weekday is the next one, never today", () => {
    expect(ok("friday 15:30 pay the invoice")).toEqual({ at: at(2026, 12, 11, 15, 30), note: "pay the invoice" });
    expect(ok("next monday plan").at).toBe(at(2026, 12, 14, 9));
    expect(ok("on friday at 3pm x").at).toBe(at(2026, 12, 11, 15));
    expect(ok("wednesday x").at).toBe(at(2026, 12, 16, 9)); // today is a Wednesday: a week from now
  });
  it("a calendar date", () => {
    expect(ok("on 2026-12-24 at 10 buy gifts")).toEqual({ at: at(2026, 12, 24, 10), note: "buy gifts" });
    expect(ok("2027-01-05 start").at).toBe(at(2027, 1, 5, 9));
  });
  it("at a time: the next time the clock shows it", () => {
    expect(ok("at 5pm stand-up").at).toBe(at(2026, 12, 9, 17));
    expect(ok("at 9am stand-up").at).toBe(at(2026, 12, 10, 9)); // 9:00 has gone: tomorrow
  });
  it("drops filler between the time and the note, and keeps the note as typed", () => {
    expect(ok("in 1 hour me to Call ANNA about the Q4 plan").note).toBe("Call ANNA about the Q4 plan");
    expect(ok("tomorrow at 9, that I owe a reply").note).toBe("I owe a reply");
  });
});

describe("/remind: what it refuses, with a reason", () => {
  it("has no time, no note, an impossible time or date, or a time that has passed", () => {
    expect(refused("")).toMatch(/when and what/i);
    expect(refused("call Anna")).toMatch(/could not tell when/i);
    expect(refused("in 2 hours")).toMatch(/what should i remind/i);
    expect(refused("tomorrow at 9")).toMatch(/what should i remind/i);
    expect(refused("tomorrow at 25 x")).toBeTruthy();
    expect(refused("tomorrow at 13pm x")).toBeTruthy();
    expect(refused("tomorrow at 9:75 x")).toBeTruthy();
    expect(refused("on 2026-02-31 x")).toMatch(/not a real date/i);
    expect(refused("today at 8 call")).toMatch(/passed/i);
    expect(refused("in 0 minutes x")).toBeTruthy();
  });
  it("does not read a bare number after a day as a time", () => {
    // "friday 9 reports" could be nine o'clock or nine reports; without am/pm, minutes or "at" it is part of the note
    expect(ok("friday 9 reports to file")).toEqual({ at: at(2026, 12, 11, 9), note: "9 reports to file" });
  });
});
