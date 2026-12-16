import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const request = vi.fn();
vi.mock("@/services/http", () => ({ request: (...args: unknown[]) => request(...args), USE_MOCK_TRANSPORT: false }));
vi.mock("../../src/services/http", () => ({ request: (...args: unknown[]) => request(...args), USE_MOCK_TRANSPORT: false }));

const all = { workspaceId: "w1", me: { id: "u1" }, workspaces: ["W"], channels: ["C"], users: ["U"], teams: ["T"], notifications: ["N"], inbox: ["I"], preferences: { p: 1 } };

describe("the opening request", () => {
  let startupPart: typeof import("../../src/services/bootstrap").startupPart;
  let resetStartup: typeof import("../../src/services/bootstrap").resetStartup;

  beforeEach(async () => {
    vi.useFakeTimers();
    vi.stubGlobal("window", {});
    request.mockReset();
    vi.resetModules();
    ({ startupPart, resetStartup } = await import("../../src/services/bootstrap"));
    resetStartup();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("sends one request for every question asked at the start", async () => {
    request.mockResolvedValue(all);
    const ask = vi.fn();
    const got = await Promise.all([startupPart("users", ask), startupPart("teams", ask), startupPart("preferences", ask), startupPart("me", ask)]);
    expect(got).toEqual([["U"], ["T"], { p: 1 }, { id: "u1" }]);
    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith("/bootstrap");
    expect(ask).not.toHaveBeenCalled();
  });

  it("hands each part over once: asking again goes to the server (the data may have changed)", async () => {
    request.mockResolvedValue(all);
    await startupPart("users", async () => ["fresh"] as never);
    const again = vi.fn(async () => ["fresh"] as never);
    expect(await startupPart("users", again)).toEqual(["fresh"]);
    expect(again).toHaveBeenCalledTimes(1);
  });

  it("does not use it for a question asked long after the start", async () => {
    request.mockResolvedValue(all);
    await startupPart("users", async () => [] as never);
    vi.advanceTimersByTime(9_000);
    const ask = vi.fn(async () => ["later"] as never);
    expect(await startupPart("teams", ask)).toEqual(["later"]);
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it("falls back to each separate request when the combined one fails", async () => {
    request.mockRejectedValue({ code: "boom", status: 500 });
    const ask = vi.fn(async () => ["own"] as never);
    expect(await startupPart("users", ask)).toEqual(["own"]);
    expect(await startupPart("teams", ask)).toEqual(["own"]);
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it("does not hand over a part that does not apply to the question", async () => {
    request.mockResolvedValue(all);
    const ask = vi.fn(async () => ["other workspace"] as never);
    expect(await startupPart("channels", ask, (everything) => everything.workspaceId === "w2")).toEqual(["other workspace"]);
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it("starts afresh after a reset, so nobody is shown the previous person's data", async () => {
    request.mockResolvedValue(all);
    await startupPart("users", async () => [] as never);
    resetStartup();
    request.mockResolvedValue({ ...all, users: ["next person"] });
    expect(await startupPart("users", async () => [] as never)).toEqual(["next person"]);
    expect(request).toHaveBeenCalledTimes(2);
  });
});
