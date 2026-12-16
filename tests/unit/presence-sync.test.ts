import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPresenceSync } from "../../src/lib/presence-sync";
import type { PresenceStatus, User } from "../../src/types";

const person = (id: string, presence: PresenceStatus = "offline"): User => ({
  id, username: id, displayName: id, fullName: id, email: `${id}@x.test`, title: "", department: "", timezone: "UTC",
  avatarUrl: null, avatarColor: 1, presence, customStatus: null, role: "member", isBot: false, lastActiveAt: "2026-01-01T00:00:00.000Z",
});

describe("presence changes without refetching", () => {
  let client: QueryClient;
  let sync: ReturnType<typeof createPresenceSync>;
  let now = 1_800_000_000_000;

  beforeEach(() => {
    vi.useFakeTimers();
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    sync = createPresenceSync(client, () => now);
  });
  afterEach(() => {
    sync.stop();
    client.clear();
    vi.useRealTimers();
  });

  it("changes that one person in the directory, the member lists and the signed-in person, and asks for nothing", () => {
    const refetch = vi.fn();
    client.setQueryData(["users"], [person("a"), person("b"), person("c")]);
    client.setQueryData(["channel-members", "ch1"], [person("a"), person("b")]);
    client.setQueryData(["channel-members", "ch2"], [person("c")]);
    client.setQueryData(["current-user"], person("b"));
    client.getQueryCache().subscribe((event) => { if (event.type === "updated" && event.action.type === "fetch") refetch(); });

    sync.onEvent({ userId: "b", status: "online" });
    vi.advanceTimersByTime(5_000);

    expect(client.getQueryData<User[]>(["users"])!.map((p) => p.presence)).toEqual(["offline", "online", "offline"]);
    expect(client.getQueryData<User[]>(["channel-members", "ch1"])!.map((p) => p.presence)).toEqual(["offline", "online"]);
    expect(client.getQueryData<User[]>(["channel-members", "ch2"])!.map((p) => p.presence)).toEqual(["offline"]);
    expect(client.getQueryData<User>(["current-user"])!.presence).toBe("online");
    expect(refetch).not.toHaveBeenCalled();
  });

  it("leaves a list alone, the very same object, when nothing about it changed (so nothing re-renders)", () => {
    const list = [person("a", "online"), person("b")];
    client.setQueryData(["users"], list);
    sync.onEvent({ userId: "a", status: "online" });   // already online
    sync.onEvent({ userId: "zzz", status: "online" }); // not in this list
    expect(client.getQueryData(["users"])).toBe(list);
  });

  it("a burst of 200 events does not refetch anything", () => {
    client.setQueryData(["users"], Array.from({ length: 200 }, (_, i) => person(`p${i}`)));
    const queryFn = vi.fn();
    client.setQueryDefaults(["users"], { queryFn });
    for (let i = 0; i < 200; i++) sync.onEvent({ userId: `p${i}`, status: i % 2 ? "online" : "away" });
    vi.advanceTimersByTime(10_000);
    expect(queryFn).not.toHaveBeenCalled();
    expect(client.getQueryData<User[]>(["users"])!.filter((p) => p.presence !== "offline")).toHaveLength(200);
  });

  it("an event that arrives before the list has loaded is applied when it does", async () => {
    vi.useRealTimers();
    let release!: (people: User[]) => void;
    const loading = client.fetchQuery({ queryKey: ["users"], queryFn: () => new Promise<User[]>((resolve) => { release = resolve; }) });
    sync.onEvent({ userId: "b", status: "online" }); // nothing cached yet to change
    release([person("a"), person("b", "offline")]);  // the answer was read before they came online
    await loading;
    expect(client.getQueryData<User[]>(["users"])!.find((p) => p.id === "b")!.presence).toBe("online");
  });

  it("does not apply an old event to data that loads much later", async () => {
    vi.useRealTimers();
    sync.onEvent({ userId: "b", status: "online" });
    now += 60_000; // a minute on
    await client.fetchQuery({ queryKey: ["users"], queryFn: async () => [person("a"), person("b", "offline")] });
    expect(client.getQueryData<User[]>(["users"])!.find((p) => p.id === "b")!.presence).toBe("offline");
  });

  it("asks once, after a short pause, about someone the list has never heard of (a new account)", async () => {
    vi.useRealTimers();
    const queryFn = vi.fn(async () => [person("a"), person("new"), person("new2")]);
    const watching = new QueryObserver(client, { queryKey: ["users"], queryFn, staleTime: Infinity });
    const stopWatching = watching.subscribe(() => {});
    await vi.waitFor(() => expect(queryFn).toHaveBeenCalledTimes(1)); // the first load
    await vi.waitFor(() => expect(client.getQueryData<User[]>(["users"])).toBeDefined());

    client.setQueryData(["users"], [person("a")]); // a list that does not have them yet
    sync.onEvent({ userId: "new", status: "online" });
    sync.onEvent({ userId: "new2", status: "online" });
    expect(queryFn).toHaveBeenCalledTimes(1); // not at once
    await vi.waitFor(() => expect(queryFn).toHaveBeenCalledTimes(2)); // then once for the burst
    await new Promise((resolve) => setTimeout(resolve, 700));
    expect(queryFn).toHaveBeenCalledTimes(2);
    stopWatching();
  });
});
