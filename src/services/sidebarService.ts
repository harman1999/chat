import type { ID } from "@/types";
import { mockResolve, request, USE_MOCK_TRANSPORT } from "./http";

export interface SidebarCategory {
  id: ID;
  name: string;
  position: number;
  /** The channels and direct messages filed in it (only ones you are still in). */
  channelIds: ID[];
}

/** A person's own sidebar categories: private to them, per workspace. */
export const sidebarService = {
  async categories(): Promise<SidebarCategory[]> {
    if (USE_MOCK_TRANSPORT) return mockResolve([], 60);
    return (await request<{ items: SidebarCategory[] }>("/sidebar/categories")).items;
  },

  async create(name: string): Promise<SidebarCategory> {
    if (USE_MOCK_TRANSPORT) return mockResolve({ id: `sc_mock_${name}`, name, position: 0, channelIds: [] }, 100);
    return request<SidebarCategory>("/sidebar/categories", { method: "POST", body: { name } });
  },

  async update(id: ID, change: { name?: string; position?: number }): Promise<void> {
    if (USE_MOCK_TRANSPORT) return mockResolve(undefined, 100);
    await request(`/sidebar/categories/${encodeURIComponent(id)}`, { method: "PATCH", body: change });
  },

  async remove(id: ID): Promise<void> {
    if (USE_MOCK_TRANSPORT) return mockResolve(undefined, 100);
    return request<void>(`/sidebar/categories/${encodeURIComponent(id)}`, { method: "DELETE" });
  },

  /** File a channel or direct message in a category, or (null) take it out. */
  async file(channelId: ID, categoryId: ID | null): Promise<void> {
    if (USE_MOCK_TRANSPORT) return mockResolve(undefined, 100);
    return request<void>(`/channels/${encodeURIComponent(channelId)}/category`, { method: "PUT", body: { categoryId } });
  },
};
