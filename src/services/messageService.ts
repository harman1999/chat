import type { ID, Message, Paginated } from "@/types";
import { currentUserId, messagesByChannel, repliesByRootId } from "@/data";
import { mockResolve, request, USE_MOCK_TRANSPORT } from "./http";

export interface ScheduledMessage {
  id: ID;
  channelId: ID;
  channelName: string;
  channelKind: string;
  body: string;
  threadRootId: ID | null;
  sendAt: string;
  status: "pending" | "sending" | "failed";
  failure: string | null;
  /** Files that will go with it. */
  attachments: { id: ID; name: string; kind: string; sizeBytes: number }[];
}

export interface Reminder {
  id: ID;
  /** Null for a note to yourself (`/remind …`). */
  messageId: ID | null;
  channelId: ID | null;
  channelName: string | null;
  channelKind: string | null;
  authorName: string | null;
  /** The message's text, or the note. */
  preview: string;
  isNote: boolean;
  remindAt: string;
}

export interface LinkPreview {
  /** The address as written in the message — never one the page claims for itself. */
  url: string;
  title: string;
  description: string;
  siteName: string;
  /** Where this app serves the card's picture (never the linked site), when the page had one that passed the checks. */
  image?: string | null;
}

export interface SendMessageInput {
  channelId: ID;
  body: string;
  threadRootId?: ID | null;
  attachmentIds?: ID[];
  /** Makes this a poll: `body` is its question. */
  poll?: { options: string[]; closesAt?: string | null; maxVotes?: number | null };
}

/** Matches the page size the API will use, so scroll behaviour stays identical. */
export const MESSAGE_PAGE_SIZE = 40;

/**
 * Messages are paginated backwards from newest: the first page is the tail of
 * the channel, and `nextCursor` is the id of the oldest item returned. Items
 * always come back in ascending chronological order.
 */
export const messageService = {
  async list(channelId: ID, cursor?: string | null): Promise<Paginated<Message>> {
    if (!USE_MOCK_TRANSPORT) {
      const query = cursor ? `?cursor=${encodeURIComponent(cursor)}` : "";
      return request<Paginated<Message>>(`/channels/${channelId}/messages${query}`);
    }

    const all = messagesByChannel[channelId] ?? [];
    const end = cursor ? all.findIndex((message) => message.id === cursor) : all.length;
    const safeEnd = end < 0 ? all.length : end;
    const start = Math.max(0, safeEnd - MESSAGE_PAGE_SIZE);
    const items = all.slice(start, safeEnd);

    return mockResolve(
      {
        items,
        nextCursor: start > 0 ? items[0]?.id ?? null : null,
        hasMore: start > 0,
      },
      cursor ? 380 : 260,
    );
  },

  /** Messages the user has saved for later, newest first. */
  async listSaved(): Promise<Message[]> {
    if (!USE_MOCK_TRANSPORT) return request<Message[]>("/me/saved");

    const matches: Message[] = [];
    for (const list of Object.values(messagesByChannel)) {
      for (const message of list) if (message.isSaved) matches.push(message);
    }
    matches.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
    return mockResolve(matches, 200);
  },

  /** Every message that mentions the signed-in user, newest first. */
  async listMentions(): Promise<Message[]> {
    if (!USE_MOCK_TRANSPORT) return request<Message[]>("/me/mentions");

    const matches: Message[] = [];
    for (const list of Object.values(messagesByChannel)) {
      for (const message of list) {
        if (message.mentionedUserIds.includes(currentUserId)) matches.push(message);
      }
    }
    for (const list of Object.values(repliesByRootId)) {
      for (const message of list) {
        if (message.mentionedUserIds.includes(currentUserId)) matches.push(message);
      }
    }

    matches.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
    return mockResolve(matches, 220);
  },

  async listThread(rootId: ID): Promise<Message[]> {
    if (USE_MOCK_TRANSPORT) return mockResolve(repliesByRootId[rootId] ?? []);
    return request<Message[]>(`/messages/${rootId}/replies`);
  },

  async send(input: SendMessageInput): Promise<Message | null> {
    if (USE_MOCK_TRANSPORT) return mockResolve(null, 240);
    return request<Message>(`/channels/${input.channelId}/messages`, { method: "POST", body: input });
  },

  /** Writes a message now to be sent later (an ISO time). Needs the real server. */
  async schedule(input: { channelId: ID; body: string; sendAt: string; threadRootId?: ID | null; attachmentIds?: ID[] }): Promise<{ id: ID; sendAt: string }> {
    if (USE_MOCK_TRANSPORT) return mockResolve({ id: `sm_mock_${Date.now()}`, sendAt: input.sendAt }, 200);
    return request<{ id: ID; sendAt: string }>(`/channels/${input.channelId}/scheduled`, {
      method: "POST",
      body: { body: input.body, sendAt: input.sendAt, threadRootId: input.threadRootId ?? null, attachmentIds: input.attachmentIds ?? [] },
    });
  },

  /** What the pages linked from a message say about themselves (fetched and kept by the server). */
  async linkPreviews(messageId: ID): Promise<LinkPreview[]> {
    if (USE_MOCK_TRANSPORT) return mockResolve([], 60);
    return (await request<{ items: LinkPreview[] }>(`/messages/${encodeURIComponent(messageId)}/link-previews`)).items;
  },

  /** The author removes (or brings back) the link cards on their own message. */
  async setLinkPreviewsHidden(messageId: ID, hidden: boolean): Promise<void> {
    if (USE_MOCK_TRANSPORT) return mockResolve(undefined, 100);
    return request<void>(`/messages/${encodeURIComponent(messageId)}/link-previews`, { method: "PUT", body: { hidden } });
  },

  /** "Remind me about this message" at an ISO time. Needs the real server. */
  async remind(messageId: ID, remindAt: string): Promise<{ id: ID; remindAt: string }> {
    if (USE_MOCK_TRANSPORT) return mockResolve({ id: `rm_mock_${Date.now()}`, remindAt }, 150);
    return request<{ id: ID; remindAt: string }>(`/messages/${encodeURIComponent(messageId)}/remind`, { method: "POST", body: { remindAt } });
  },

  /** A reminder that is not about a message (`/remind …`): the instant was worked out in the browser. */
  async remindNote(input: { remindAt: string; note: string; channelId?: ID }): Promise<{ id: ID; remindAt: string }> {
    if (USE_MOCK_TRANSPORT) return mockResolve({ id: `rm_mock_${Date.now()}`, remindAt: input.remindAt }, 150);
    return request<{ id: ID; remindAt: string }>("/reminders", { method: "POST", body: input });
  },

  async reminders(): Promise<Reminder[]> {
    if (USE_MOCK_TRANSPORT) return mockResolve([], 100);
    return (await request<{ items: Reminder[] }>("/reminders")).items;
  },

  async cancelReminder(id: ID): Promise<void> {
    if (USE_MOCK_TRANSPORT) return mockResolve(undefined, 100);
    return request<void>(`/reminders/${encodeURIComponent(id)}`, { method: "DELETE" });
  },

  async scheduled(): Promise<ScheduledMessage[]> {
    if (USE_MOCK_TRANSPORT) return mockResolve([], 100);
    return (await request<{ items: ScheduledMessage[] }>("/scheduled")).items;
  },

  /** Changes the text and/or the time of one that has not been sent (or fixes one that failed, with a new time). */
  async updateScheduled(id: ID, change: { body?: string; sendAt?: string; attachmentIds?: ID[] }): Promise<void> {
    if (USE_MOCK_TRANSPORT) return mockResolve(undefined, 100);
    await request<unknown>(`/scheduled/${encodeURIComponent(id)}`, { method: "PATCH", body: change });
  },

  /** Cancels one — or clears one that could not be sent. */
  async cancelScheduled(id: ID): Promise<void> {
    if (USE_MOCK_TRANSPORT) return mockResolve(undefined, 100);
    return request<void>(`/scheduled/${encodeURIComponent(id)}`, { method: "DELETE" });
  },

  async update(id: ID, body: string): Promise<void> {
    if (USE_MOCK_TRANSPORT) return mockResolve(undefined, 160);
    return request<void>(`/messages/${id}`, { method: "PATCH", body: { body } });
  },

  async remove(id: ID): Promise<void> {
    if (USE_MOCK_TRANSPORT) return mockResolve(undefined, 160);
    return request<void>(`/messages/${id}`, { method: "DELETE" });
  },

  async addReaction(id: ID, emoji: string): Promise<void> {
    if (USE_MOCK_TRANSPORT) return mockResolve(undefined, 90);
    return request<void>(`/messages/${id}/reactions`, { method: "POST", body: { emoji } });
  },

  async removeReaction(id: ID, emoji: string): Promise<void> {
    if (USE_MOCK_TRANSPORT) return mockResolve(undefined, 90);
    return request<void>(`/messages/${id}/reactions/${encodeURIComponent(emoji)}`, { method: "DELETE" });
  },

  /** Casts (or changes) the signed-in person's vote. Single-select: a second call replaces the first. */
  async vote(id: ID, optionId: ID): Promise<void> {
    if (USE_MOCK_TRANSPORT) return mockResolve(undefined, 90);
    return request<void>(`/messages/${id}/vote`, { method: "POST", body: { optionId } });
  },

  async retractVote(id: ID): Promise<void> {
    if (USE_MOCK_TRANSPORT) return mockResolve(undefined, 90);
    return request<void>(`/messages/${id}/vote`, { method: "DELETE" });
  },

  /** Translates one message for the caller only — nothing is stored or shown to anyone else. */
  async translate(id: ID, targetLang: string): Promise<{ text: string; sourceLang: string; targetLang: string }> {
    if (USE_MOCK_TRANSPORT) return mockResolve({ text: "(mock translation)", sourceLang: "en", targetLang }, 200);
    return request<{ text: string; sourceLang: string; targetLang: string }>(`/messages/${id}/translate`, {
      method: "POST",
      body: { targetLang },
    });
  },

  async setPinned(id: ID, isPinned: boolean): Promise<void> {
    if (USE_MOCK_TRANSPORT) return mockResolve(undefined, 120);
    return request<void>(`/messages/${id}/pin`, { method: "PUT", body: { isPinned } });
  },

  async setSaved(id: ID, isSaved: boolean): Promise<void> {
    if (USE_MOCK_TRANSPORT) return mockResolve(undefined, 120);
    return request<void>(`/messages/${id}/save`, { method: "PUT", body: { isSaved } });
  },
};
