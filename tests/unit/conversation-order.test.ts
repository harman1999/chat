import { describe, expect, it } from "vitest";
import { needsAttention, nextUnreadConversation, rankConversations } from "../../src/lib/conversation-order";
import type { Channel } from "../../src/types";

const ch = (id: string, extra: Partial<Channel> = {}): Channel =>
  ({ id, name: id, kind: "public", unreadCount: 0, mentionCount: 0, isMuted: false, isArchived: false, lastMessageAt: null, ...extra }) as Channel;

describe("needsAttention", () => {
  it("is unread, or mentioned; muted unread does not count but a mention in a muted one does; archived never", () => {
    expect(needsAttention(ch("a"))).toBe(false);
    expect(needsAttention(ch("a", { unreadCount: 2 }))).toBe(true);
    expect(needsAttention(ch("a", { unreadCount: 2, isMuted: true }))).toBe(false);
    expect(needsAttention(ch("a", { mentionCount: 1, isMuted: true }))).toBe(true);
    expect(needsAttention(ch("a", { unreadCount: 2, isArchived: true }))).toBe(false);
  });
});

describe("nextUnreadConversation", () => {
  it("goes to a mention before plain unread, then the most recent, and never to the open one", () => {
    const list = [
      ch("old", { unreadCount: 1, lastMessageAt: "2026-01-01T00:00:00Z" }),
      ch("new", { unreadCount: 1, lastMessageAt: "2026-02-01T00:00:00Z" }),
      ch("mention", { mentionCount: 1, lastMessageAt: "2025-01-01T00:00:00Z" }),
      ch("quiet"),
    ];
    expect(nextUnreadConversation(list, null)?.id).toBe("mention");
    expect(nextUnreadConversation(list, "mention")?.id).toBe("new");
    expect(nextUnreadConversation(list.slice(0, 2), "new")?.id).toBe("old");
  });
  it("is nothing when there is nothing unread", () => {
    expect(nextUnreadConversation([ch("a"), ch("b", { unreadCount: 3, isMuted: true })], "a")).toBeNull();
    expect(nextUnreadConversation([ch("a", { unreadCount: 1 })], "a")).toBeNull();
  });
});

describe("rankConversations", () => {
  const items = [
    { channel: ch("general", { lastMessageAt: "2026-01-01T00:00:00Z" }), label: "general" },
    { channel: ch("dm1", { kind: "dm", unreadCount: 1, lastMessageAt: "2025-01-01T00:00:00Z" }), label: "Priya Shah" },
    { channel: ch("eng", { lastMessageAt: "2026-03-01T00:00:00Z" }), label: "engineering" },
    { channel: ch("gone", { isArchived: true }), label: "general-old" },
  ];
  it("without text: unread first, then recent; archived left out", () => {
    expect(rankConversations(items, "").map((i) => i.channel.id)).toEqual(["dm1", "eng", "general"]);
  });
  it("with text: every word must be in the name; a name starting with it comes first", () => {
    expect(rankConversations(items, "en").map((i) => i.channel.id)).toEqual(["eng", "general"]);
    expect(rankConversations(items, "shah priya").map((i) => i.channel.id)).toEqual(["dm1"]);
    expect(rankConversations(items, "zzz")).toEqual([]);
  });
});
