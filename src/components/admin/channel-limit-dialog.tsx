"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { adminService, channelService } from "@/services";
import { isApiError } from "@/services/http";
import { useWorkspaceStore } from "@/store";
import type { AdminUser } from "@/types";

/**
 * Keeps a guest to an exact list of channels: from then on nobody can add them to another one (the database refuses it).
 * Direct messages with people they can see are not affected. Opened for one guest at a time (remounted per person).
 */
export function ChannelLimitDialog({ person, onClose }: { person: AdminUser | null; onClose: () => void }) {
  return (
    <Dialog open={person !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-md">{person && <ChannelLimitForm key={person.id} person={person} onClose={onClose} />}</DialogContent>
    </Dialog>
  );
}

function ChannelLimitForm({ person, onClose }: { person: AdminUser; onClose: () => void }) {
  const queryClient = useQueryClient();
  const workspaceId = useWorkspaceStore((state) => state.workspaceId);
  const { data: channels } = useQuery({ queryKey: ["channels", workspaceId], queryFn: () => channelService.listChannels(workspaceId), enabled: Boolean(workspaceId) });
  const [limited, setLimited] = useState(person.channelLimit !== null);
  const [chosen, setChosen] = useState<string[]>(person.channelLimit ?? []);
  const [capped, setCapped] = useState(person.channelCap !== null);
  const [cap, setCap] = useState(String(person.channelCap ?? 3));
  const [outside, setOutside] = useState<string | null>(null); // the server's words when they are in channels that are not listed
  const [overCap, setOverCap] = useState<string | null>(null); // ...or when they are in more channels than the number
  const [isSaving, setIsSaving] = useState(false);
  const offered = (channels ?? []).filter((channel) => channel.kind === "public" || channel.kind === "private");

  const save = async (removeOthers: boolean) => {
    setIsSaving(true);
    setOverCap(null);
    try {
      // The number first: it refuses (409) before anything is changed when they are already in more channels than it.
      await adminService.setChannelCap(person.id, capped ? Number(cap) : null);
      await adminService.setChannelLimit(person.id, limited ? chosen : null, removeOthers);
      await queryClient.invalidateQueries({ queryKey: ["admin-users"] });
      toast.success(limited || capped ? "Channel limits saved" : "No channel limits");
      onClose();
    } catch (error) {
      if (isApiError(error) && error.status === 409 && error.code === "over_cap") setOverCap(error.message);
      else if (isApiError(error) && error.status === 409) setOutside(error.message);
      else toast.error("Could not change it", { description: isApiError(error) ? error.message : undefined });
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>Channels for {person.displayName}</DialogTitle>
        <DialogDescription>Keep this guest to certain channels, or to a number of them. Nobody, including members, can add them to another one. Direct messages are not affected.</DialogDescription>
      </DialogHeader>
      <form
        className="space-y-3 px-5 py-4"
        onSubmit={(event) => {
          event.preventDefault();
          setOutside(null);
          void save(false);
        }}
      >
        <label className="flex items-center gap-2 text-sm text-fg">
          <input type="checkbox" checked={limited} onChange={(event) => { setLimited(event.target.checked); setOutside(null); }} />
          Keep them to a list of channels
        </label>
        {limited && (
          <fieldset className="space-y-1" aria-label="Channels they may be in">
            {offered.length === 0 ? (
              <p className="text-2xs text-fg-subtle">No channels to offer.</p>
            ) : (
              <ul className="max-h-48 space-y-0.5 overflow-y-auto scrollbar-thin">
                {offered.map((channel) => (
                  <li key={channel.id}>
                    <label className="flex items-center gap-2 text-xs text-fg">
                      <input
                        type="checkbox"
                        checked={chosen.includes(channel.id)}
                        onChange={(event) => { setChosen((all) => (event.target.checked ? [...all, channel.id] : all.filter((id) => id !== channel.id))); setOutside(null); }}
                      />
                      <span className="truncate">{channel.kind === "private" ? "🔒 " : "#"}{channel.name}</span>
                    </label>
                  </li>
                ))}
              </ul>
            )}
            <p className="text-2xs text-fg-subtle">An empty list keeps them to direct messages only.</p>
          </fieldset>
        )}
        <div className="space-y-1.5 border-t border-border pt-3">
          <label className="flex items-center gap-2 text-sm text-fg">
            <input type="checkbox" checked={capped} onChange={(event) => { setCapped(event.target.checked); setOverCap(null); }} />
            Allow at most a number of channels
          </label>
          {capped && (
            <div className="flex items-center gap-2 pl-6">
              <input
                type="number"
                min={0}
                max={100}
                step={1}
                value={cap}
                aria-label="Most channels"
                onChange={(event) => { setCap(event.target.value); setOverCap(null); }}
                className="h-8 w-20 rounded-md border border-border bg-surface px-2 text-sm text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              />
              <span className="text-2xs text-fg-subtle">channels in all. Direct messages are not counted; 0 keeps them to direct messages.</span>
            </div>
          )}
          {overCap && <p role="alert" className="rounded-md border border-warning/40 bg-warning/5 p-2 text-xs text-fg">{overCap}</p>}
        </div>
        {outside && (
          <div role="alert" className="space-y-2 rounded-md border border-warning/40 bg-warning/5 p-2 text-xs text-fg">
            <p>{outside}</p>
            <Button type="button" variant="danger" size="sm" disabled={isSaving} onClick={() => void save(true)}>
              Remove them from those channels and save
            </Button>
          </div>
        )}
        <Button type="submit" variant="primary" size="sm" className="w-full" disabled={isSaving || (capped && !/^\d{1,3}$/.test(cap))}>Save</Button>
      </form>
    </>
  );
}
