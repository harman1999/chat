import { request } from "./http";
import type { ID } from "@/types";

export type WorkflowTrigger =
  | { type: "message_keyword"; channelId: ID; keyword: string }
  | { type: "card_moved"; channelId: ID; columnId: ID }
  | { type: "member_joined"; channelId: ID }
  | { type: "reaction_added"; channelId: ID; emoji?: string }
  | { type: "schedule"; every: "minutes" | "hour" | "day" | "weekday" | "week"; time: string; weekday?: number; timeZone: string; interval?: number }
  | { type: "webhook" };
/** "Only if": all of them have to hold. */
export type WorkflowCondition =
  | { type: "text_contains"; value: string }
  | { type: "text_excludes"; value: string }
  | { type: "person_is"; userId: ID }
  | { type: "person_is_not"; userId: ID };
export type WorkflowAction =
  | { type: "post_message"; channelId: ID; text: string }
  | { type: "create_card"; channelId: ID; columnId: ID; title: string }
  /** Sends the text as JSON to an address outside. Once saved the address comes back hidden (`https://host/(hidden)`); sending that back unchanged keeps it. */
  | { type: "call_url"; url: string; text: string; headers?: { name: string; value: string }[]; login?: WorkflowLogin };

/** "Log in first": send these fields to another address, take the token from its JSON answer, and send it with the call as `header: prefix + token`. Values are never given back. */
export interface WorkflowLogin { url: string; format: "json" | "form" | "basic"; fields: { name: string; value: string }[]; tokenField: string; header: string; prefix: string }

/** "Otherwise if": tried in order after the main conditions fail; the first whose conditions all hold has its steps done. */
export interface WorkflowBranch { conditions: WorkflowCondition[]; actions: WorkflowAction[] }

export interface Workflow {
  id: ID;
  name: string;
  enabled: boolean;
  trigger: WorkflowTrigger;
  conditions: WorkflowCondition[];
  actions: WorkflowAction[];
  /** "Otherwise": done when the trigger fired but the "only if" did not hold. */
  elseActions: WorkflowAction[];
  branches: WorkflowBranch[];
  /** Start of a webhook's secret address (the rest is shown once, when it is made). */
  webhookPrefix: string | null;
  /** Sends to an outside address and signs it (the secret is shown once, when made). */
  signed: boolean;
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
  /** `webhookUrl` comes back once, for a webhook trigger. */
  create: (input: { name: string; trigger: WorkflowTrigger; conditions: WorkflowCondition[]; actions: WorkflowAction[]; elseActions: WorkflowAction[]; branches: WorkflowBranch[] }) => request<{ id: ID; webhookUrl?: string; signingSecret?: string }>("/admin/workflows", { method: "POST", body: input }),
  /** Any of these may be changed; a new trigger or new steps make the person saving it the one it runs as. */
  update: (id: ID, input: { name?: string; trigger?: WorkflowTrigger; conditions?: WorkflowCondition[]; actions?: WorkflowAction[]; elseActions?: WorkflowAction[]; branches?: WorkflowBranch[] }) =>
    request<{ webhookUrl?: string; signingSecret?: string } | undefined>(`/admin/workflows/${id}`, { method: "PATCH", body: input }),
  /** A new signing secret for a workflow with an outside step, shown once; the old one stops verifying at once. */
  renewSigningSecret: (id: ID) => request<{ signingSecret: string }>(`/admin/workflows/${id}/signing-secret`, { method: "POST", body: {} }),
  /** A new secret address for a webhook workflow, shown once; the old one stops working. */
  renewWebhook: (id: ID) => request<{ webhookUrl: string }>(`/admin/workflows/${id}/webhook`, { method: "POST", body: {} }),
  setEnabled: (id: ID, enabled: boolean) => request<void>(`/admin/workflows/${id}`, { method: "PATCH", body: { enabled } }),
  remove: (id: ID) => request<void>(`/admin/workflows/${id}`, { method: "DELETE" }),
  runs: async (id: ID) => (await request<{ runs: WorkflowRun[] }>(`/admin/workflows/${id}`)).runs,
};
