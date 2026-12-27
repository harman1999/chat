import { describe, expect, it } from "vitest";
import { acquireUpload, createMemoryStore, LEASE_MS } from "../../server/lib/in-flight";

const MB = 1024 * 1024;
const limits = { perUser: 3, budgetBytes: 300 * MB };

describe("the cap on uploads in flight", () => {
  it("lets one person run a few at once, and refuses the next", async () => {
    const store = createMemoryStore();
    const held = [];
    for (let i = 0; i < 3; i++) {
      const got = await acquireUpload("ann", 1 * MB, limits, store);
      expect("lease" in got).toBe(true);
      held.push(got);
    }
    expect(await acquireUpload("ann", 1 * MB, limits, store)).toEqual({ refused: "user_cap" });
    // someone else is not held up by Ann
    expect("lease" in (await acquireUpload("bob", 1 * MB, limits, store))).toBe(true);
  });

  it("gives the place back when an upload ends", async () => {
    const store = createMemoryStore();
    const first = await acquireUpload("ann", 1 * MB, { ...limits, perUser: 1 }, store);
    expect(await acquireUpload("ann", 1 * MB, { ...limits, perUser: 1 }, store)).toEqual({ refused: "user_cap" });
    if ("lease" in first) await first.lease.release();
    expect("lease" in (await acquireUpload("ann", 1 * MB, { ...limits, perUser: 1 }, store))).toBe(true);
  });

  it("limits the total size in flight across people, not just the count", async () => {
    const store = createMemoryStore();
    expect("lease" in (await acquireUpload("ann", 100 * MB, limits, store))).toBe(true);
    expect("lease" in (await acquireUpload("bob", 100 * MB, limits, store))).toBe(true);
    expect("lease" in (await acquireUpload("cat", 100 * MB, limits, store))).toBe(true);
    // 300 MB are being received: a fourth person with a big file waits, even holding nothing themselves
    expect(await acquireUpload("dan", 100 * MB, limits, store)).toEqual({ refused: "budget" });
    // small files still fit once there is room
    const room = createMemoryStore();
    await acquireUpload("ann", 299 * MB, limits, room);
    expect("lease" in (await acquireUpload("bob", 1 * MB, limits, room))).toBe(true);
    expect(await acquireUpload("cat", 1 * MB, limits, room)).toEqual({ refused: "budget" });
  });

  it("frees the room when the biggest upload finishes", async () => {
    const store = createMemoryStore();
    const big = await acquireUpload("ann", 250 * MB, limits, store);
    expect(await acquireUpload("bob", 100 * MB, limits, store)).toEqual({ refused: "budget" });
    if ("lease" in big) await big.lease.release();
    expect("lease" in (await acquireUpload("bob", 100 * MB, limits, store))).toBe(true);
  });

  it("does not let a lost upload hold its place for ever", async () => {
    const store = createMemoryStore();
    const small = { ...limits, perUser: 1 };
    const realNow = Date.now;
    try {
      expect("lease" in (await acquireUpload("ann", MB, small, store))).toBe(true); // never released: the process died
      expect(await acquireUpload("ann", MB, small, store)).toEqual({ refused: "user_cap" });
      Date.now = () => realNow() + LEASE_MS + 1000;
      expect("lease" in (await acquireUpload("ann", MB, small, store))).toBe(true);
    } finally {
      Date.now = realNow;
    }
  });

  it("releasing twice, or a place that is gone, does no harm", async () => {
    const store = createMemoryStore();
    const got = await acquireUpload("ann", MB, limits, store);
    if (!("lease" in got)) throw new Error("expected a lease");
    await got.lease.release();
    await got.lease.release();
    expect("lease" in (await acquireUpload("ann", MB, limits, store))).toBe(true);
  });
});
