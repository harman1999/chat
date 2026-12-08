import { request } from "./http";
import type { ID } from "@/types";

export interface ChannelShare {
  id: ID;
  channelId: ID;
  channelName: string;
  hostWorkspaceName: string;
  partnerWorkspaceName: string;
  status: "pending" | "active";
  direction: "outgoing" | "incoming";
}

/** Administration → shared channels: open one of our channels to another workspace, or answer an offer. */
export const sharedChannelService = {
  list: () => request<ChannelShare[]>("/shared-channels"),
  offer: (channelId: ID, workspace: string) => request<ChannelShare>("/shared-channels", { method: "POST", body: { channelId, workspace } }),
  answer: (id: ID, accept: boolean) => request<ChannelShare>(`/shared-channels/${id}`, { method: "PATCH", body: { accept } }),
  end: (id: ID) => request<void>(`/shared-channels/${id}`, { method: "DELETE" }),
};
