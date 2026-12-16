import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BUSY_RETRIES, busyWaitMs, request } from "../../src/services/http";

const busy = () => new Response(JSON.stringify({ code: "busy", message: "The server is busy.", status: 503 }), { status: 503, headers: { "Retry-After": "2", "Content-Type": "application/json" } });
const ok = () => new Response(JSON.stringify({ hello: "there" }), { status: 200, headers: { "Content-Type": "application/json" } });

describe("a read that is told the server is busy", () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockReset();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("asks again after the wait it was given, and gets its answer", async () => {
    fetchMock.mockResolvedValueOnce(busy()).mockResolvedValueOnce(busy()).mockResolvedValueOnce(ok());
    const answer = request<{ hello: string }>("/bootstrap");
    await vi.advanceTimersByTimeAsync(60_000);
    await expect(answer).resolves.toEqual({ hello: "there" });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("gives up after a few tries and says what it was told", async () => {
    fetchMock.mockImplementation(async () => busy());
    const answer = request("/bootstrap").catch((error) => error);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(await answer).toMatchObject({ code: "busy", status: 503 });
    expect(fetchMock).toHaveBeenCalledTimes(1 + BUSY_RETRIES);
  });

  it("never repeats a write", async () => {
    fetchMock.mockImplementation(async () => busy());
    const answer = request("/channels/c1/messages", { method: "POST", body: { body: "hi" } }).catch((error) => error);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(await answer).toMatchObject({ status: 503 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does not wait on other failures", async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ code: "forbidden", message: "no", status: 403 }), { status: 403 }));
    await expect(request("/x")).rejects.toMatchObject({ status: 403 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("waits longer each time, follows what the server asked for, and spreads the crowd", () => {
    expect(busyWaitMs(2, 1, 0)).toBe(2000);
    expect(busyWaitMs(2, 3, 0)).toBe(6000);
    expect(busyWaitMs(Number.NaN, 1, 0)).toBe(2000); // no Retry-After given
    expect(busyWaitMs(1000, 1, 0)).toBe(30_000);     // never longer than half a minute a time
    expect(busyWaitMs(2, 1, 1)).toBeGreaterThan(busyWaitMs(2, 1, 0));
  });
});
