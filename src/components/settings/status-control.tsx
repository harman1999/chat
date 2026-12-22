"use client";

import { Clock, X } from "lucide-react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { STATUS_PRESETS } from "@/config";
import { useCurrentUser } from "@/hooks";
import { userService } from "@/services";
import { cn } from "@/lib/utils";
import type { UserStatus } from "@/types";

const DURATIONS: { label: string; minutes: number | null }[] = [
  { label: "Don't clear", minutes: null },
  { label: "30 minutes", minutes: 30 },
  { label: "1 hour", minutes: 60 },
  { label: "4 hours", minutes: 240 },
  { label: "Today", minutes: 480 },
];

function expiryLabel(status: UserStatus): string | null {
  if (!status.expiresAt) return null;
  const minutes = Math.round((Date.parse(status.expiresAt) - Date.now()) / 60_000);
  if (minutes <= 0) return "Expired";
  if (minutes < 60) return `Clears in ${minutes} min`;
  return `Clears in ${Math.round(minutes / 60)} h`;
}

/** Saves (or, with null, clears) the status and refreshes what shows it. True when it worked. */
async function saveStatus(queryClient: QueryClient, next: UserStatus | null): Promise<boolean> {
  try {
    await userService.setCustomStatus(next);
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["current-user"] }),
      queryClient.invalidateQueries({ queryKey: ["users"] }),
    ]);
    toast.success(next ? "Status updated" : "Status cleared");
    return true;
  } catch {
    toast.error("Could not change your status", { description: "Try again in a moment." });
    return false;
  }
}

/**
 * The editing form. It keeps its own draft, so a half-typed status is never written until it is saved, and it is
 * mounted fresh each time it is shown (a popover or dialog only renders it while open), which starts the draft
 * from the saved status.
 */
function StatusEditor({ status, onDone }: { status: UserStatus | null; onDone: () => void }) {
  const queryClient = useQueryClient();
  const [draftText, setDraftText] = useState(status?.text ?? "");
  const [draftEmoji, setDraftEmoji] = useState(status?.emoji ?? "💬");
  const [draftMinutes, setDraftMinutes] = useState<number | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  const save = async () => {
    if (!draftText.trim() || isSaving) return;
    setIsSaving(true);
    const ok = await saveStatus(queryClient, {
      emoji: draftEmoji,
      text: draftText.trim(),
      expiresAt: draftMinutes ? new Date(Date.now() + draftMinutes * 60_000).toISOString() : null,
    });
    setIsSaving(false);
    if (ok) onDone();
  };

  return (
    <>
      <div className="flex gap-2">
        <button
          type="button"
          aria-label="Change status emoji"
          onClick={() => {
            const pool: string[] = STATUS_PRESETS.map((preset) => preset.emoji);
            setDraftEmoji(pool[(pool.indexOf(draftEmoji) + 1) % pool.length]);
          }}
          className="grid size-8 shrink-0 place-items-center rounded-md border border-border bg-surface-subtle text-base transition-colors hover:bg-surface-hover"
        >
          {draftEmoji}
        </button>
        <Input
          autoFocus
          value={draftText}
          maxLength={100}
          placeholder="What's your status?"
          aria-label="Status message"
          onChange={(event) => setDraftText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter") return;
            event.preventDefault();
            void save();
          }}
        />
      </div>

      <p className="mb-1 mt-3 text-2xs font-semibold uppercase tracking-[0.06em] text-fg-subtle">Suggestions</p>
      <ul className="max-h-44 space-y-px overflow-y-auto scrollbar-thin">
        {STATUS_PRESETS.map((preset) => (
          <li key={preset.text}>
            <button
              type="button"
              onClick={() => {
                setDraftEmoji(preset.emoji);
                setDraftText(preset.text);
                setDraftMinutes(preset.minutes);
              }}
              className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm transition-colors hover:bg-surface-hover"
            >
              <span aria-hidden>{preset.emoji}</span>
              <span className="truncate text-fg">{preset.text}</span>
              {preset.minutes && <span className="ml-auto shrink-0 text-2xs text-fg-subtle">{preset.minutes} min</span>}
            </button>
          </li>
        ))}
      </ul>

      <div className="mt-3 flex items-center gap-2 border-t border-border pt-3">
        <Clock className="size-3.5 shrink-0 text-fg-subtle" aria-hidden />
        <select
          aria-label="Clear status after"
          value={draftMinutes ?? ""}
          onChange={(event) => setDraftMinutes(event.target.value ? Number(event.target.value) : null)}
          className="h-7 flex-1 rounded-md border border-border bg-surface px-1.5 text-xs text-fg"
        >
          {DURATIONS.map((duration) => (
            <option key={duration.label} value={duration.minutes ?? ""}>
              {duration.label}
            </option>
          ))}
        </select>
      </div>

      <div className="mt-3 flex justify-end gap-2">
        <Button variant="ghost" size="sm" onClick={onDone}>
          Cancel
        </Button>
        <Button variant="primary" size="sm" disabled={!draftText.trim() || isSaving} onClick={() => void save()}>
          Save status
        </Button>
      </div>
    </>
  );
}

/**
 * Status editor for Settings → Profile: a button that opens the editor in a popover.
 * (The account menu uses {@link StatusDialog} instead: a popover nested inside a menu is fragile.)
 */
export function StatusControl({ compact = false }: { compact?: boolean }) {
  const queryClient = useQueryClient();
  // The saved status comes from the account.
  const { data: user } = useCurrentUser();
  const status: UserStatus | null = user?.customStatus ?? null;
  const [isOpen, setIsOpen] = useState(false);

  return (
    <div className={cn("flex flex-wrap items-center gap-2", compact && "w-full")}>
      <Popover open={isOpen} onOpenChange={setIsOpen}>
        <PopoverTrigger asChild>
          <button
            type="button"
            className={cn(
              "flex h-8 items-center gap-2 rounded-md border border-border bg-surface px-2.5 text-sm shadow-xs transition-colors hover:border-border-strong hover:bg-surface-hover",
              compact && "w-full",
            )}
          >
            <span aria-hidden className="text-base leading-none">
              {status?.emoji ?? "💬"}
            </span>
            <span className={cn("truncate", status ? "text-fg" : "text-fg-subtle")}>{status?.text ?? "Set a status"}</span>
          </button>
        </PopoverTrigger>

        <PopoverContent align="start" className="w-80 p-3">
          <StatusEditor status={status} onDone={() => setIsOpen(false)} />
        </PopoverContent>
      </Popover>

      {status && (
        <>
          {expiryLabel(status) && <span className="text-2xs text-fg-subtle">{expiryLabel(status)}</span>}
          <Button variant="ghost" size="sm" onClick={() => void saveStatus(queryClient, null)}>
            <X />
            Clear
          </Button>
        </>
      )}
    </div>
  );
}

/** The same editor in its own window, opened from the account menu. */
export function StatusDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const queryClient = useQueryClient();
  const { data: user } = useCurrentUser();
  const status: UserStatus | null = user?.customStatus ?? null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>Set your status</DialogTitle>
          <DialogDescription>Shown next to your name. Clears itself if you choose a time.</DialogDescription>
        </DialogHeader>
        <div className="p-4">
          <StatusEditor status={status} onDone={() => onOpenChange(false)} />
          {status && (
            <Button
              variant="ghost"
              size="sm"
              className="mt-2"
              onClick={async () => {
                if (await saveStatus(queryClient, null)) onOpenChange(false);
              }}
            >
              <X />
              Clear status
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
