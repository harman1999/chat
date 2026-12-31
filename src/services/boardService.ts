import { request } from "./http";
import type { ID } from "@/types";

export interface BoardLabel {
  id: ID;
  name: string;
  color: string;
  position: number;
}
export interface ChecklistItem {
  id: ID;
  text: string;
  isDone: boolean;
  position: number;
}
export interface Assignee {
  id: ID;
  displayName: string;
}
export interface BoardCard {
  id: ID;
  title: string;
  description: string;
  assignees: Assignee[];
  /** YYYY-MM-DD */
  dueDate: string | null;
  position: number;
  commentCount: number;
  labels: Pick<BoardLabel, "id" | "name" | "color">[];
  checklistDone: number;
  checklistTotal: number;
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
  /** Replaces the whole set when given. */
  assigneeIds?: ID[];
  dueDate?: string | null;
  columnId?: ID;
  position?: number;
}
export interface MyCard {
  id: ID;
  channelId: ID;
  channelName: string;
  columnName: string;
  title: string;
  dueDate: string | null;
  assignees: Assignee[];
  createdBy: ID | null;
  createdByName: string | null;
  labels: Pick<BoardLabel, "id" | "name" | "color">[];
  checklistDone: number;
  checklistTotal: number;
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

  labels: async (channelId: ID) => (await request<{ items: BoardLabel[] }>(`/channels/${channelId}/board/labels`)).items,
  addLabel: (channelId: ID, name: string, color: string) => request<{ id: ID }>(`/channels/${channelId}/board/labels`, { method: "POST", body: { name, color } }),
  removeLabel: (channelId: ID, labelId: ID) => request<void>(`/channels/${channelId}/board/labels/${labelId}`, { method: "DELETE" }),
  setCardLabel: (channelId: ID, cardId: ID, labelId: ID, attached: boolean) =>
    request<void>(`/channels/${channelId}/board/cards/${cardId}/labels/${labelId}`, { method: attached ? "PUT" : "DELETE" }),

  checklist: async (channelId: ID, cardId: ID) => (await request<{ items: ChecklistItem[] }>(`/channels/${channelId}/board/cards/${cardId}/checklist`)).items,
  addChecklistItem: (channelId: ID, cardId: ID, text: string) =>
    request<{ id: ID }>(`/channels/${channelId}/board/cards/${cardId}/checklist`, { method: "POST", body: { text } }),
  setChecklistItemDone: (channelId: ID, cardId: ID, itemId: ID, isDone: boolean) =>
    request<void>(`/channels/${channelId}/board/cards/${cardId}/checklist/${itemId}`, { method: "PATCH", body: { isDone } }),
  removeChecklistItem: (channelId: ID, cardId: ID, itemId: ID) =>
    request<void>(`/channels/${channelId}/board/cards/${cardId}/checklist/${itemId}`, { method: "DELETE" }),

  mine: async () => (await request<{ items: MyCard[] }>("/me/cards")).items,
};
