import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Lane } from "../../server/lib/admission";
import { BusyError } from "../../server/lib/busy";

describe("a lane", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("lets `limit` through at once and the rest in the order they came, as places free up", async () => {
    const lane = new Lane("t", 2, 10_000, 100);
    const order: number[] = [];
    const releases: (() => void)[] = [];
    const go = (n: number) => lane.acquire().then((release) => { order.push(n); releases.push(release); });
    await Promise.all([go(1), go(2)]);
    const third = go(3), fourth = go(4), fifth = go(5);
    await vi.advanceTimersByTimeAsync(0);
    expect(order).toEqual([1, 2]);
    expect(lane.state).toEqual({ running: 2, waiting: 3 });
    releases[0]();
    await third;
    expect(order).toEqual([1, 2, 3]);
    releases[1]();
    await fourth;
    releases[2]();
    await fifth;
    expect(order).toEqual([1, 2, 3, 4, 5]);
  });

  it("turns away what would wait too long, with a busy answer, and does not let it take a place later", async () => {
    const lane = new Lane("t", 1, 5_000, 100);
    const first = await lane.acquire();
    const late = lane.acquire().catch((error) => error);
    await vi.advanceTimersByTimeAsync(5_001);
    const error = await late;
    expect(error).toBeInstanceOf(BusyError);
    expect(error).toMatchObject({ code: "busy", retryAfterSeconds: 2 });
    expect(lane.state).toEqual({ running: 1, waiting: 0 });
    first();
    expect(lane.state).toEqual({ running: 0, waiting: 0 }); // nobody was left waiting to be let in
  });

  it("turns away at once when too many are already waiting", async () => {
    const lane = new Lane("t", 1, 60_000, 2);
    await lane.acquire();
    void lane.acquire();
    void lane.acquire();
    await expect(lane.acquire()).rejects.toBeInstanceOf(BusyError);
    expect(lane.state.waiting).toBe(2);
  });

  it("a release called twice frees one place only", async () => {
    const lane = new Lane("t", 1, 10_000, 100);
    const release = await lane.acquire();
    const next = lane.acquire();
    release();
    release();
    await next;
    expect(lane.state).toEqual({ running: 1, waiting: 0 });
  });
});
