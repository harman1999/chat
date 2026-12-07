import { describe, expect, it } from "vitest";
import { matchingWatchWord } from "@server/lib/watch-words";
import { messageEmail } from "@server/lib/mail-templates";
import { shouldEmail } from "@server/lib/notify-email";
import { shouldPush } from "@server/lib/notify-push";

describe("watch words", () => {
  it("matches whole words, any case, and says which of the list matched", () => {
    expect(matchingWatchWord("Time to Deploy!", ["lunch", "deploy"])).toBe("deploy");
    expect(matchingWatchWord("deploy", ["Deploy"])).toBe("Deploy");
    expect(matchingWatchWord("the on-call engineer", ["on-call"])).toBe("on-call");
    expect(matchingWatchWord("café open", ["café"])).toBe("café");
  });
  it("does not match inside another word", () => {
    expect(matchingWatchWord("the redeployment finished", ["deploy"])).toBeNull();
    expect(matchingWatchWord("deployments are green", ["deploy"])).toBeNull();
    expect(matchingWatchWord("a_deploy_b", ["deploy"])).toBeNull();
  });
  it("treats punctuation in a word literally and ignores junk", () => {
    expect(matchingWatchWord("anything at all", [".*", "a|b", "(", ""])).toBeNull();
    expect(matchingWatchWord("use c++ today", ["c++"])).toBe("c++");
    expect(matchingWatchWord("x", "not a list")).toBeNull();
    expect(matchingWatchWord("x", [1, null, {}])).toBeNull();
    expect(matchingWatchWord("", ["a"])).toBeNull();
    expect(matchingWatchWord("hello", ["x".repeat(500)])).toBeNull();
  });
});

describe("who is told about thread replies and watch words", () => {
  const target = (notifications: Record<string, unknown>) => ({ userId: "u", email: "e", name: "n", presence: "away" as const, timezone: "UTC", notifications });
  const awake = { doNotDisturb: { enabled: false, from: "20:00", to: "08:00" } };

  it("thread replies follow the Thread replies switch, not the channel level", () => {
    expect(shouldEmail(target({ ...awake }), "thread")).toBe(true);
    expect(shouldEmail(target({ ...awake, threadReplies: false }), "thread")).toBe(false);
    expect(shouldEmail(target({ ...awake, channelLevel: "none" }), "thread")).toBe(true);
    expect(shouldPush(target({ ...awake, threadReplies: false }), "thread")).toBe(false);
  });
  it("watch words respect Nothing, being online, and quiet hours", () => {
    expect(shouldEmail(target({ ...awake }), "keyword")).toBe(true);
    expect(shouldEmail(target({ ...awake, channelLevel: "none" }), "keyword")).toBe(false);
    expect(shouldEmail({ ...target({ ...awake }), presence: "online" }, "keyword")).toBe(false);
    expect(shouldEmail(target({ doNotDisturb: { enabled: true, from: "00:00", to: "23:59" } }), "keyword")).toBe(false);
    expect(shouldPush(target({ ...awake, channelLevel: "none" }), "keyword")).toBe(false);
  });
});

describe("the emails say why", () => {
  const base = { to: "a@b.c", name: "A", actorName: "Ann", channelLabel: "#ops", preview: "hi", url: "https://x", settingsUrl: "https://x/s" };
  it("names the thread or the word", () => {
    expect(messageEmail({ ...base, reason: "thread" }).subject).toBe("Ann replied in a thread you follow in #ops");
    expect(messageEmail({ ...base, reason: "keyword", detail: "deploy" }).subject).toBe('Ann wrote "deploy" in #ops');
    expect(messageEmail({ ...base }).subject).toBe("Ann mentioned you in #ops");
  });
  it("escapes the word in the html", () => {
    expect(messageEmail({ ...base, reason: "keyword", detail: "<script>x</script>" }).html).not.toContain("<script>x");
  });
});
