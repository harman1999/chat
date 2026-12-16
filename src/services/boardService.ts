import { request } from "./http";
import type { ID } from "@/types";

export interface BoardCard {
  id: ID;
  title: string;
  description: string;
  assigneeId: ID | null;
  assigneeName: string | null;
  /** YYYY-MM-DD */
  dueDate: string | null;
  position: number;
  commentCount: number;
}
export interface CardComment {
  id: ID;
  authorId: ID | null;
  authorName: string | null;
  body: string;
  createdAt: string;
}
export interface BoardColumn {
  id: ID;
  name: string;
  position: number;
  cards: BoardCard[];
}
export interface CardChanges {
  title?: string;
  description?: string;
  assigneeId?: ID | null;
  dueDate?: string | null;
  columnId?: ID;
  position?: number;
}

/** A channel's task board. */
export const boardService = {
  async get(channelId: ID): Promise<BoardColumn[]> {
    return (await request<{ columns: BoardColumn[] }>(`/channels/${channelId}/board`)).columns;
  },
  addColumn: (channelId: ID, name: string) => request<{ id: ID }>(`/channels/${channelId}/board/columns`, { method: "POST", body: { name } }),
  renameColumn: (channelId: ID, columnId: ID, name: string) => request<void>(`/channels/${channelId}/board/columns/${columnId}`, { method: "PATCH", body: { name } }),
  removeColumn: (channelId: ID, columnId: ID) => request<void>(`/channels/${channelId}/board/columns/${columnId}`, { method: "DELETE" }),
  addCard: (channelId: ID, columnId: ID, title: string) => request<{ id: ID }>(`/channels/${channelId}/board/cards`, { method: "POST", body: { columnId, title } }),
  updateCard: (channelId: ID, cardId: ID, changes: CardChanges) => request<void>(`/channels/${channelId}/board/cards/${cardId}`, { method: "PATCH", body: changes }),
  comments: async (channelId: ID, cardId: ID) => (await request<{ items: CardComment[] }>(`/channels/${channelId}/board/cards/${cardId}/comments`)).items,
  addComment: (channelId: ID, cardId: ID, body: string) => request<{ id: ID }>(`/channels/${channelId}/board/cards/${cardId}/comments`, { method: "POST", body: { body } }),
  removeComment: (channelId: ID, cardId: ID, commentId: ID) => request<void>(`/channels/${channelId}/board/cards/${cardId}/comments/${commentId}`, { method: "DELETE" }),
  removeCard: (channelId: ID, cardId: ID) => request<void>(`/channels/${channelId}/board/cards/${cardId}`, { method: "DELETE" }),
};
