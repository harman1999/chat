import type { ID } from "@/types";
import { mockResolve, request, USE_MOCK_TRANSPORT } from "./http";

export interface CustomEmoji {
  id: ID;
  name: string;
  /** Same-origin, versioned: a replaced image is a new URL. */
  url: string;
  createdBy: ID | null;
}

/** A workspace's own emoji: small images used as `:name:` and as reactions. */
export const emojiService = {
  async list(): Promise<CustomEmoji[]> {
    if (USE_MOCK_TRANSPORT) return mockResolve([], 80);
    return (await request<{ items: CustomEmoji[] }>("/emoji")).items;
  },

  /** The file is the body; the name goes in the address. */
  async add(name: string, file: File): Promise<CustomEmoji> {
    if (USE_MOCK_TRANSPORT) return mockResolve({ id: `em_mock_${name}`, name, url: URL.createObjectURL(file), createdBy: null }, 250);
    return request<CustomEmoji>(`/emoji?name=${encodeURIComponent(name)}`, { method: "POST", body: file });
  },

  /** Another name for it; its reactions follow. Message text that says the old name is not rewritten. */
  async rename(id: ID, name: string): Promise<void> {
    if (USE_MOCK_TRANSPORT) return mockResolve(undefined, 120);
    return request<void>(`/emoji/${encodeURIComponent(id)}`, { method: "PATCH", body: { name } });
  },

  async remove(id: ID): Promise<void> {
    if (USE_MOCK_TRANSPORT) return mockResolve(undefined, 120);
    return request<void>(`/emoji/${encodeURIComponent(id)}`, { method: "DELETE" });
  },
};
