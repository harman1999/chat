import { describe, expect, it } from "vitest";
import { idleSecondsFrom, limitMinutes } from "../../server/lib/session-idle";

describe("time limits in minutes", () => {
  it("reads minutes, as text or number", () => {
    expect(limitMinutes(45, undefined, 1440)).toBe(45);
    expect(limitMinutes("45", undefined, 1440)).toBe(45);
  });
  it("falls back to an older whole-hours value, then to the default", () => {
    expect(limitMinutes(undefined, 2, 1440)).toBe(120);
    expect(limitMinutes(null, "3", 1440)).toBe(180);
    expect(limitMinutes(undefined, undefined, 1440)).toBe(1440);
  });
  it("minutes win over hours, and nonsense means the default", () => {
    expect(limitMinutes(30, 5, 1440)).toBe(30);
    for (const bad of [0, -3, 1.5, "abc", 525_601, NaN]) expect(limitMinutes(bad, undefined, 1440), String(bad)).toBe(1440);
    expect(limitMinutes(3, undefined, 720, 5)).toBe(720);
  });
  it("gives the inactivity limit in seconds", () => {
    expect(idleSecondsFrom("10")).toBe(600);
    expect(idleSecondsFrom(undefined, 1)).toBe(3600);
    expect(idleSecondsFrom(undefined)).toBe(86_400);
  });
});
