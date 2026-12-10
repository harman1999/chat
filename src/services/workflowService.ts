import { request } from "./http";
import type { ID } from "@/types";

export type WorkflowTrigger =
  | { type: "message_keyword"; channelId: ID; keyword: string }
  | { type: "card_moved"; channelId: ID; columnId: ID }
  | { type: "member_joined"; channelId: ID }
  | { type: "reaction_added"; channelId: ID; emoji?: string };
/** "Only if": all of them have to hold. */
export type WorkflowCondition =
  | { type: "text_contains"; value: string }
  | { type: "text_excludes"; value: string }
  | { type: "person_is"; userId: ID }
  | { type: "person_is_not"; userId: ID };
export type WorkflowAction = { type: "post_message"; channelId: ID; text: string } | { type: "create_card"; channelId: ID; columnId: ID; title: string };

export interface Workflow {
  id: ID;
  name: string;
  enabled: boolean;
  trigger: WorkflowTrigger;
  conditions: WorkflowCondition[];
  actions: WorkflowAction[];
  creatorName: string | null;
  lastStatus: "ok" | "failed" | "skipped" | null;
  lastDetail: string | null;
  lastRanAt: string | null;
}
export interface WorkflowRun {
  id: ID;
  status: "ok" | "failed" | "skipped";
  detail: string;
  ranAt: string;
}

/** Administration → workflows: when something happens in a channel, do something. */
export const workflowService = {
  list: async () => (await request<{ items: Workflow[]; max: number }>("/admin/workflows")).items,
  create: (input: { name: string; trigger: WorkflowTrigger; conditions: WorkflowCondition[]; actions: WorkflowAction[] }) => request<{ id: ID }>("/admin/workflows", { method: "POST", body: input }),
  /** Any of these may be changed; a new trigger or new steps make the person saving it the one it runs as. */
  update: (id: ID, input: { name?: string; trigger?: WorkflowTrigger; conditions?: WorkflowCondition[]; actions?: WorkflowAction[] }) => request<void>(`/admin/workflows/${id}`, { method: "PATCH", body: input }),
  setEnabled: (id: ID, enabled: boolean) => request<void>(`/admin/workflows/${id}`, { method: "PATCH", body: { enabled } }),
  remove: (id: ID) => request<void>(`/admin/workflows/${id}`, { method: "DELETE" }),
  runs: async (id: ID) => (await request<{ runs: WorkflowRun[] }>(`/admin/workflows/${id}`)).runs,
};
