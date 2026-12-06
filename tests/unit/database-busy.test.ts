import { describe, expect, it } from "vitest";
import { isDatabaseBusy } from "../../server/db/client";

describe("isDatabaseBusy", () => {
  it("recognises a connection pool that ran out of connections", () => {
    expect(isDatabaseBusy(new Error("timeout exceeded when trying to connect"))).toBe(true);
  });
  it("recognises a database that is restarting or full", () => {
    expect(isDatabaseBusy(Object.assign(new Error("x"), { code: "57P03" }))).toBe(true);
    expect(isDatabaseBusy(Object.assign(new Error("x"), { code: "53300" }))).toBe(true);
    expect(isDatabaseBusy(Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }))).toBe(true);
    expect(isDatabaseBusy(new Error("Connection terminated unexpectedly"))).toBe(true);
  });
  it("does not hide real bugs", () => {
    expect(isDatabaseBusy(new Error('column "nope" does not exist'))).toBe(false);
    expect(isDatabaseBusy(Object.assign(new Error("duplicate key"), { code: "23505" }))).toBe(false);
    expect(isDatabaseBusy(new TypeError("x is undefined"))).toBe(false);
    expect(isDatabaseBusy(null)).toBe(false);
    expect(isDatabaseBusy("timeout")).toBe(false);
  });
});
