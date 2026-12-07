import { request } from "./http";
import type { ID } from "@/types";

export interface Playbook {
  id: ID;
  name: string;
  steps: string[];
  createdBy: ID | null;
}

/** Reusable lists of steps; running one adds a card per step to a channel's board. */
export const playbookService = {
  list: async () => (await request<{ items: Playbook[] }>("/playbooks")).items,
  create: (name: string, steps: string[]) => request<{ id: ID }>("/playbooks", { method: "POST", body: { name, steps } }),
  remove: (id: ID) => request<void>(`/playbooks/${id}`, { method: "DELETE" }),
  run: (channelId: ID, playbookId: ID) => request<{ created: number }>(`/channels/${channelId}/board/playbooks`, { method: "POST", body: { playbookId } }),
};
