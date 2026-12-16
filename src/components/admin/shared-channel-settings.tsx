"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Share2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { SettingRow, SettingSection, SettingSelect } from "@/components/settings";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useActiveWorkspace } from "@/hooks";
import { channelService, sharedChannelService } from "@/services";
import type { ChannelShare } from "@/services";
import { isApiError } from "@/services/http";

/**
 * Shared channels: open one of this workspace's channels to another workspace, answer offers made to
 * this one, and end a share. Nothing opens until the other side accepts; ending removes their people at
 * once. Each side adds only its own people to the channel.
 */
export function SharedChannelSettings() {
  const queryClient = useQueryClient();
  const workspace = useActiveWorkspace();
  const { data: shares, isPending } = useQuery({ queryKey: ["admin-shared-channels"], queryFn: () => sharedChannelService.list() });
  const { data: channels } = useQuery({
    queryKey: ["shared-channel-choices", workspace?.id],
    queryFn: async () => (await channelService.listChannels(workspace!.id)).filter((channel) => channel.kind === "public" || channel.kind === "private"),
    enabled: Boolean(workspace),
  });
  const [channelId, setChannelId] = useState("");
  const [address, setAddress] = useState("");
  const [isBusy, setIsBusy] = useState(false);

  const refresh = () => queryClient.invalidateQueries({ queryKey: ["admin-shared-channels"] });
  const fail = (title: string) => (error: unknown) => toast.error(title, { description: isApiError(error) ? error.message : undefined });

  const offer = async () => {
    setIsBusy(true);
    try {
      await sharedChannelService.offer(channelId, address.trim());
      setAddress("");
      await refresh();
    } catch (error) {
      fail("Could not make the offer")(error);
    } finally {
      setIsBusy(false);
    }
  };

  const line = (share: ChannelShare) => {
    if (share.direction === "incoming") return `${share.hostWorkspaceName} offers you #${share.channelName}.`;
    return `#${share.channelName} offered to ${share.partnerWorkspaceName}.`;
  };

  return (
    <SettingSection title="Shared channels" description="Open one of your channels to another workspace. They must accept, each side adds only its own people, and ending it removes theirs at once.">
      <SettingRow label="Channel" htmlFor="sc-channel"
        control={
          <SettingSelect id="sc-channel" value={channelId} onChange={(event) => setChannelId(event.target.value)}>
            <option value="">Choose a channel…</option>
            {channels?.map((channel) => <option key={channel.id} value={channel.id}>#{channel.name}</option>)}
          </SettingSelect>
        } />
      <SettingRow label="Workspace address" htmlFor="sc-address" description="The other workspace's short name (its slug)."
        control={<Input id="sc-address" value={address} maxLength={100} onChange={(event) => setAddress(event.target.value)} />} />
      <Button onClick={() => void offer()} disabled={!channelId || !address.trim() || isBusy}>
        {isBusy ? <Loader2 className="animate-spin" /> : <Share2 />} Offer channel
      </Button>

      {isPending ? <Skeleton className="h-16 max-w-2xl" /> : (
        <ul className="max-w-2xl divide-y divide-border rounded-md border border-border" aria-label="Shared channels">
          {shares?.length === 0 && <li className="p-3 text-sm text-fg-muted">No shared channels.</li>}
          {shares?.map((share) => (
            <li key={share.id} className="flex items-center justify-between gap-3 p-3 text-sm">
              <div className="min-w-0">
                <div className="flex items-center gap-2 font-medium">
                  {share.direction === "incoming" ? share.hostWorkspaceName : share.partnerWorkspaceName}
                  <Badge>{share.status === "active" ? "Open" : share.direction === "incoming" ? "Waiting for you" : "Waiting for them"}</Badge>
                </div>
                <div className="text-xs text-fg-muted">{line(share)}</div>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                {share.direction === "incoming" && share.status === "pending" && (
                  <>
                    <Button size="sm" onClick={() => void sharedChannelService.answer(share.id, true).then(refresh, fail("Could not accept"))}>Accept</Button>
                    <Button variant="secondary" size="sm" onClick={() => void sharedChannelService.answer(share.id, false).then(refresh, fail("Could not decline"))}>Decline</Button>
                  </>
                )}
                {(share.status === "active" || share.direction === "outgoing") && (
                  <Button variant="secondary" size="sm" onClick={() => void sharedChannelService.end(share.id).then(refresh, fail("Could not end the share"))}>
                    {share.status === "active" ? "End share" : "Withdraw"}
                  </Button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </SettingSection>
  );
}
