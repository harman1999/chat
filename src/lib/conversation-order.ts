import type { Channel } from "@/types";

/** Something you would want to be taken to: unread (and not muted) or mentioned. */
export function needsAttention(conversation: Channel): boolean {
  if (conversation.isArchived) return false;
  return conversation.mentionCount > 0 || (conversation.unreadCount > 0 && !conversation.isMuted);
}

const time = (value: string | null) => (value ? Date.parse(value) || 0 : 0);

/** Mentions first, then the most recently active. */
function byAttention(a: Channel, b: Channel): number {
  if ((a.mentionCount > 0) !== (b.mentionCount > 0)) return a.mentionCount > 0 ? -1 : 1;
  return time(b.lastMessageAt) - time(a.lastMessageAt);
}

/**
 * Where "next unread conversation" goes: the first conversation, other than the one open, that has
 * something you have not read. Reading one clears it, so pressing again moves on to the next.
 */
export function nextUnreadConversation(conversations: Channel[], activeId: string | null): Channel | null {
  return conversations.filter((c) => c.id !== activeId && needsAttention(c)).sort(byAttention)[0] ?? null;
}

/**
 * The list behind "jump to a conversation": ones with something unread first, then the most recently
 * active; with text typed, only those whose name contains every word of it (names starting with the
 * text come before the rest).
 */
export function rankConversations<T extends { channel: Channel; label: string }>(items: T[], term: string): T[] {
  const words = term.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const matching = items.filter((item) => !item.channel.isArchived && words.every((w) => item.label.toLowerCase().includes(w)));
  const starts = (item: T) => (words.length > 0 && item.label.toLowerCase().startsWith(words[0]) ? 0 : 1);
  return matching.sort((a, b) => {
    if (starts(a) !== starts(b)) return starts(a) - starts(b);
    const attention = Number(needsAttention(b.channel)) - Number(needsAttention(a.channel));
    return attention || byAttention(a.channel, b.channel);
  });
}
