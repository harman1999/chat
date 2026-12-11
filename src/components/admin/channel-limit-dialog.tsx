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
  const [outside, setOutside] = useState<string | null>(null); // the server's words when they are in channels that are not listed
  const [isSaving, setIsSaving] = useState(false);
  const offered = (channels ?? []).filter((channel) => channel.kind === "public" || channel.kind === "private");

  const save = async (removeOthers: boolean) => {
    setIsSaving(true);
    try {
      await adminService.setChannelLimit(person.id, limited ? chosen : null, removeOthers);
      await queryClient.invalidateQueries({ queryKey: ["admin-users"] });
      toast.success(limited ? "Channel limit saved" : "No channel limit");
      onClose();
    } catch (error) {
      if (isApiError(error) && error.status === 409) setOutside(error.message);
      else toast.error("Could not change it", { description: isApiError(error) ? error.message : undefined });
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>Channels for {person.displayName}</DialogTitle>
        <DialogDescription>Keep this guest to certain channels. Nobody, including members, can add them to any other channel. Direct messages are not affected.</DialogDescription>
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
        {outside && (
          <div role="alert" className="space-y-2 rounded-md border border-warning/40 bg-warning/5 p-2 text-xs text-fg">
            <p>{outside}</p>
            <Button type="button" variant="danger" size="sm" disabled={isSaving} onClick={() => void save(true)}>
              Remove them from those channels and save
            </Button>
          </div>
        )}
        <Button type="submit" variant="primary" size="sm" className="w-full" disabled={isSaving}>Save</Button>
      </form>
    </>
  );
}
