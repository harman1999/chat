"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarClock, Loader2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Hint } from "@/components/ui/tooltip";
import { messageService } from "@/services";
import { isApiError } from "@/services/http";
import type { ScheduledMessage } from "@/services/messageService";
import type { ID } from "@/types";

const SCHEDULED_KEY = ["scheduled-messages"];

const when = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

/** A local date-and-time as the browser's own `datetime-local` text. */
const local = (date: Date) => {
  const shifted = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
  return shifted.toISOString().slice(0, 16);
};

function presets(now = new Date()): { label: string; at: Date }[] {
  const at = (days: number, hour: number) => {
    const date = new Date(now);
    date.setDate(date.getDate() + days);
    date.setHours(hour, 0, 0, 0);
    return date;
  };
  const list: { label: string; at: Date }[] = [{ label: "In 1 hour", at: new Date(now.getTime() + 60 * 60_000) }];
  if (now.getHours() < 8) list.push({ label: "Today at 9:00", at: at(0, 9) });
  else if (now.getHours() < 16) list.push({ label: "Today at 17:00", at: at(0, 17) });
  list.push({ label: "Tomorrow at 9:00", at: at(1, 9) });
  const untilMonday = ((8 - now.getDay()) % 7) || 7;
  list.push({ label: "Monday at 9:00", at: at(untilMonday, 9) });
  return list;
}

/**
 * "Send later": a clock beside Send. Pick a time and the message is written now and sent by the
 * server at that time, as you — so it goes out even if you are offline. Your waiting messages (and any
 * that could not be sent) are listed in a dialog, where each can be cancelled.
 */
export function ScheduleMenu({
  channelId,
  threadRootId,
  draft,
  attachmentIds = [],
  disabledReason,
  onScheduled,
}: {
  channelId: ID;
  threadRootId?: ID | null;
  draft: string;
  /** Files already uploaded for this message; they go with it when it is sent. */
  attachmentIds?: ID[];
  /** Why it cannot be used right now (for example, a file is attached), or null. */
  disabledReason: string | null;
  /** Called once it is scheduled, so the composer can clear its draft. */
  onScheduled: () => void;
}) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [listOpen, setListOpen] = useState(false);
  const [custom, setCustom] = useState("");
  const [isBusy, setIsBusy] = useState(false);
  // Worked out when the menu opens, not on every render: they depend on the clock.
  const [choices, setChoices] = useState<{ presets: { label: string; at: Date }[]; min: string }>({ presets: [], min: "" });
  const { data: waiting } = useQuery({ queryKey: SCHEDULED_KEY, queryFn: () => messageService.scheduled(), staleTime: 30_000 });
  const count = waiting?.filter((item) => item.status !== "failed").length ?? 0;
  const failedCount = waiting?.filter((item) => item.status === "failed").length ?? 0;
  const canSchedule = (draft.trim().length > 0 || attachmentIds.length > 0) && !disabledReason && !isBusy;

  const schedule = async (at: Date) => {
    if (!canSchedule) return;
    setIsBusy(true);
    try {
      await messageService.schedule({ channelId, body: draft.trim(), sendAt: at.toISOString(), threadRootId: threadRootId ?? null, attachmentIds });
      onScheduled();
      setOpen(false);
      setCustom("");
      await queryClient.invalidateQueries({ queryKey: SCHEDULED_KEY });
      toast.success("Scheduled", { description: `It will be sent ${when(at.toISOString())}.` });
    } catch (error) {
      toast.error("Could not schedule it", { description: isApiError(error) ? error.message : undefined });
    } finally {
      setIsBusy(false);
    }
  };

  return (
    <>
      <Popover
        open={open}
        onOpenChange={(next) => {
          if (next) setChoices({ presets: presets(), min: local(new Date(Date.now() + 60_000)) });
          setOpen(next);
        }}
      >
        <Hint label={disabledReason ?? "Send later"}>
          <PopoverTrigger asChild>
            <Button variant="ghost" size="icon-sm" aria-label="Send later" className="relative">
              <CalendarClock />
              {(count > 0 || failedCount > 0) && (
                <span
                  aria-hidden
                  className={`absolute right-0.5 top-0.5 size-1.5 rounded-full ${failedCount > 0 ? "bg-danger" : "bg-accent"}`}
                />
              )}
            </Button>
          </PopoverTrigger>
        </Hint>
        <PopoverContent align="end" side="top" className="w-64 space-y-2">
          <p className="text-xs font-medium text-fg">Send later</p>
          {disabledReason && <p className="text-2xs text-fg-subtle">{disabledReason}</p>}
          <div className="grid gap-1">
            {choices.presets.map((preset) => (
              <Button key={preset.label} variant="ghost" size="sm" className="justify-between" disabled={!canSchedule} onClick={() => void schedule(preset.at)}>
                <span>{preset.label}</span>
                <span className="text-2xs text-fg-subtle">{preset.at.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}</span>
              </Button>
            ))}
          </div>
          <div className="space-y-1.5 border-t border-border pt-2">
            <label htmlFor="schedule-custom" className="text-2xs text-fg-subtle">
              Pick a date and time
            </label>
            <div className="flex gap-1.5">
              <input
                id="schedule-custom"
                type="datetime-local"
                value={custom}
                min={choices.min}
                onChange={(event) => setCustom(event.target.value)}
                className="h-8 min-w-0 flex-1 rounded-md border border-border bg-surface px-2 text-xs text-fg"
              />
              <Button size="sm" variant="primary" disabled={!canSchedule || !custom} onClick={() => void schedule(new Date(custom))}>
                {isBusy ? <Loader2 className="animate-spin" /> : "Set"}
              </Button>
            </div>
          </div>
          <Button
            variant="ghost"
            size="sm"
            className="w-full justify-start text-fg-muted"
            onClick={() => {
              setOpen(false);
              setListOpen(true);
            }}
          >
            Scheduled and reminders{count + failedCount > 0 ? ` (${count + failedCount})` : ""}
          </Button>
        </PopoverContent>
      </Popover>
      <ScheduledList open={listOpen} onOpenChange={setListOpen} />
    </>
  );
}

function ScheduledList({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const queryClient = useQueryClient();
  const { data, isPending } = useQuery({ queryKey: SCHEDULED_KEY, queryFn: () => messageService.scheduled(), enabled: open });
  const { data: reminders } = useQuery({ queryKey: ["reminders"], queryFn: () => messageService.reminders(), enabled: open });

  const removeReminder = async (id: ID) => {
    try {
      await messageService.cancelReminder(id);
    } catch (error) {
      toast.error("Could not remove it", { description: isApiError(error) ? error.message : undefined });
    }
    await queryClient.invalidateQueries({ queryKey: ["reminders"] });
  };

  const cancel = async (id: ID, failed: boolean) => {
    try {
      await messageService.cancelScheduled(id);
      await queryClient.invalidateQueries({ queryKey: SCHEDULED_KEY });
      toast.success(failed ? "Removed" : "Cancelled", { description: failed ? undefined : "It will not be sent." });
    } catch (error) {
      toast.error("Could not cancel it", { description: isApiError(error) ? error.message : "It may have just been sent." });
      await queryClient.invalidateQueries({ queryKey: SCHEDULED_KEY });
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Scheduled messages and reminders</DialogTitle>
          <DialogDescription>Messages are sent as you at the time shown, even if you are not signed in then. Reminders come to your notifications.</DialogDescription>
        </DialogHeader>
        <div className="max-h-[60vh] divide-y divide-border overflow-y-auto">
          {isPending && <p className="px-5 py-4 text-sm text-fg-subtle">Loading…</p>}
          {data?.length === 0 && reminders?.length === 0 && <p className="px-5 py-6 text-center text-sm text-fg-subtle">Nothing is scheduled.</p>}
          {data?.map((item) => (
            <ScheduledRow key={item.id} item={item} onCancel={() => void cancel(item.id, item.status === "failed")} />
          ))}
          {reminders?.map((item) => (
            <div key={item.id} className="flex items-start justify-between gap-3 px-5 py-3">
              <div className="min-w-0 space-y-0.5">
                <p className="text-xs text-fg-subtle">
                  Reminder · {item.isNote ? "Note to yourself" : item.channelKind === "dm" || item.channelKind === "group_dm" ? "Direct message" : `#${item.channelName}`} · {when(item.remindAt)}
                </p>
                <p className="line-clamp-3 whitespace-pre-wrap break-words text-sm text-fg">
                  {item.authorName && <span className="text-fg-subtle">{item.authorName}: </span>}
                  {item.preview}
                </p>
              </div>
              <Button variant="ghost" size="sm" onClick={() => void removeReminder(item.id)}>
                Remove
              </Button>
            </div>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}

/**
 * One waiting (or failed) message: its text and time, with Edit. Editing is in place: the text and the time,
 * saved together. A message that was not sent goes back in the queue when it is saved, and needs a time that is ahead.
 */
function ScheduledRow({ item, onCancel }: { item: ScheduledMessage; onCancel: () => void }) {
  const queryClient = useQueryClient();
  const [isEditing, setIsEditing] = useState(false);
  const [text, setText] = useState(item.body);
  // The files that stay with it: all of them to begin with, and any can be taken off while editing.
  const [keptFiles, setKeptFiles] = useState(item.attachments);
  const [time, setTime] = useState("");
  const [min, setMin] = useState("");
  const [isSaving, setIsSaving] = useState(false);
  const failed = item.status === "failed";

  const startEditing = () => {
    setText(item.body);
    setKeptFiles(item.attachments);
    // A message that was not sent has a time that has passed (or soon will): ask for a new one rather than offering the old.
    setTime(failed ? "" : local(new Date(item.sendAt)));
    setMin(local(new Date(Date.now() + 60_000)));
    setIsEditing(true);
  };

  const save = async () => {
    const change: { body?: string; sendAt?: string; attachmentIds?: ID[] } = {};
    if (text.trim() !== item.body) change.body = text.trim();
    if (keptFiles.length !== item.attachments.length) change.attachmentIds = keptFiles.map((file) => file.id);
    if (time) {
      const at = new Date(time);
      if (failed || at.toISOString() !== item.sendAt) change.sendAt = at.toISOString();
    }
    if (change.body === undefined && !change.sendAt && !change.attachmentIds) {
      setIsEditing(false);
      return;
    }
    setIsSaving(true);
    try {
      await messageService.updateScheduled(item.id, change);
      await queryClient.invalidateQueries({ queryKey: SCHEDULED_KEY });
      toast.success("Saved", { description: change.sendAt ? `It will be sent ${when(change.sendAt)}.` : undefined });
      setIsEditing(false);
    } catch (error) {
      toast.error("Could not save it", { description: isApiError(error) ? error.message : undefined });
      await queryClient.invalidateQueries({ queryKey: SCHEDULED_KEY });
    } finally {
      setIsSaving(false);
    }
  };

  if (isEditing) {
    return (
      <form
        noValidate // a time that has passed is explained by the server, not silently blocked by the browser
        className="space-y-2 px-5 py-3"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <p className="text-xs text-fg-subtle">
          {item.channelKind === "dm" || item.channelKind === "group_dm" ? "Direct message" : `#${item.channelName}`}
        </p>
        <textarea
          aria-label="Message text"
          value={text}
          maxLength={12_000}
          rows={3}
          onChange={(event) => setText(event.target.value)}
          className="w-full resize-y rounded-md border border-border bg-surface px-2 py-1.5 text-sm text-fg"
        />
        {keptFiles.length > 0 && (
          <ul className="space-y-1">
            {keptFiles.map((file) => (
              <li key={file.id} className="flex items-center justify-between gap-2 rounded border border-border px-2 py-1 text-xs text-fg">
                <span className="min-w-0 truncate">{file.name}</span>
                <button
                  type="button"
                  aria-label={`Take ${file.name} off this message`}
                  className="shrink-0 text-fg-subtle hover:text-fg"
                  onClick={() => setKeptFiles((current) => current.filter((other) => other.id !== file.id))}
                >
                  ✕
                </button>
              </li>
            ))}
          </ul>
        )}
        <input
          aria-label="Send at"
          type="datetime-local"
          value={time}
          min={min}
          onChange={(event) => setTime(event.target.value)}
          className="h-8 w-full rounded-md border border-border bg-surface px-2 text-xs text-fg"
        />
        {failed && <p className="text-2xs text-fg-subtle">This one was not sent. Saving puts it back in the queue at the time you choose.</p>}
        <div className="flex gap-2">
          <Button type="submit" size="sm" variant="primary" disabled={isSaving || (!text.trim() && keptFiles.length === 0) || (failed && !time)}>
            Save
          </Button>
          <Button type="button" size="sm" variant="ghost" disabled={isSaving} onClick={() => setIsEditing(false)}>
            Cancel
          </Button>
        </div>
      </form>
    );
  }

  return (
    <div className="flex items-start justify-between gap-3 px-5 py-3">
      <div className="min-w-0 space-y-0.5">
        <p className="text-xs text-fg-subtle">
          {item.channelKind === "dm" || item.channelKind === "group_dm" ? "Direct message" : `#${item.channelName}`}
          {" · "}
          {failed ? <span className="font-medium text-danger">Not sent</span> : when(item.sendAt)}
        </p>
        {item.body && <p className="line-clamp-3 whitespace-pre-wrap break-words text-sm text-fg">{item.body}</p>}
        {item.attachments.length > 0 && (
          <p className="truncate text-xs text-fg-muted">
            {item.attachments.length === 1 ? "1 file" : `${item.attachments.length} files`}: {item.attachments.map((file) => file.name).join(", ")}
          </p>
        )}
        {item.failure && <p className="text-xs text-danger">{item.failure}</p>}
      </div>
      <div className="flex shrink-0 gap-1">
        <Button variant="ghost" size="sm" disabled={item.status === "sending"} onClick={startEditing}>
          Edit
        </Button>
        <Button variant="ghost" size="sm" disabled={item.status === "sending"} onClick={onCancel}>
          {failed ? "Remove" : "Cancel"}
        </Button>
      </div>
    </div>
  );
}
