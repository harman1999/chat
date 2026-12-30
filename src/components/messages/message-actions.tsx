"use client";

import * as React from "react";
import {
  AlarmClock,
  Bookmark,
  BookmarkCheck,
  Copy,
  Languages,
  Link2,
  MessageSquareReply,
  MoreVertical,
  Pencil,
  Pin,
  PinOff,
  SmilePlus,
  Trash2,
  MailOpen,
} from "lucide-react";
import { TRANSLATE_LANGUAGES } from "@/lib/translate-languages";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Hint } from "@/components/ui/tooltip";
import { messageService } from "@/services";
import { isApiError } from "@/services/http";
import { toast } from "sonner";
import { useQueryClient } from "@tanstack/react-query";
import { cn } from "@/lib/utils";
import type { Message } from "@/types";
import { EmojiPicker } from "./emoji-picker";

/**
 * Forwards its ref and props to the underlying button so it can serve directly
 * as an `asChild` trigger. Previously each trigger wrapped this in a `<span>`,
 * which meant `aria-expanded` and `aria-haspopup` landed on the span rather
 * than the control a screen reader actually focuses.
 */
const ToolbarButton = React.forwardRef<
  HTMLButtonElement,
  React.ComponentProps<"button"> & { label: string; shortcut?: string }
>(function ToolbarButton({ label, shortcut, className, children, ...props }, ref) {
  return (
    <Hint label={label} shortcut={shortcut} side="top">
      <button
        ref={ref}
        type="button"
        aria-label={label}
        className={cn(
          "grid size-7 place-items-center rounded-md text-fg-muted transition-colors",
          "hover:bg-surface-hover hover:text-fg active:bg-surface-active",
          "[&_svg]:size-4",
          className,
        )}
        {...props}
      >
        {children}
      </button>
    </Hint>
  );
});

/** When "remind me" lands: counted from now, or the next 9:00 (tomorrow, or Monday). */
const REMINDER_CHOICES: { label: string; at: () => Date }[] = [
  { label: "In 20 minutes", at: () => new Date(Date.now() + 20 * 60_000) },
  { label: "In 1 hour", at: () => new Date(Date.now() + 60 * 60_000) },
  { label: "In 3 hours", at: () => new Date(Date.now() + 3 * 60 * 60_000) },
  {
    label: "Tomorrow at 9:00",
    at: () => {
      const date = new Date();
      date.setDate(date.getDate() + 1);
      date.setHours(9, 0, 0, 0);
      return date;
    },
  },
  {
    label: "Monday at 9:00",
    at: () => {
      const date = new Date();
      date.setDate(date.getDate() + (((8 - date.getDay()) % 7) || 7));
      date.setHours(9, 0, 0, 0);
      return date;
    },
  },
];

/** A local date-and-time as the browser's own `datetime-local` text. */
const localInput = (date: Date) => new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
/** A reminder must be at least this far ahead (the server refuses anything nearer than 20 seconds). */
const MIN_LEAD_MS = 60_000;

export interface MessageActionHandlers {
  onReact: (emoji: string, name: string) => void;
  onReply: () => void;
  onToggleSave: () => void;
  onCopyText: () => void;
  onCopyLink: () => void;
  onEdit: () => void;
  onDelete: () => void;
  onTogglePin: () => void;
  onMarkUnread: () => void;
  onTranslate: (targetLang: string) => void;
}

/**
 * Hover toolbar. Rendered for every message but only painted on hover, focus
 * within the row, or while one of its menus is open — so keyboard users get it
 * at exactly the same moments as pointer users.
 */
export function MessageActions({
  message,
  canManage,
  canReply = true,
  isMenuOpen,
  onMenuOpenChange,
  handlers,
}: {
  message: Message;
  canManage: boolean;
  /** Threads are one level deep, so replies themselves cannot be replied to. */
  canReply?: boolean;
  isMenuOpen: boolean;
  onMenuOpenChange: (open: boolean) => void;
  handlers: MessageActionHandlers;
}) {
  const queryClient = useQueryClient();
  // "Pick a date and time…": a small dialog, kept outside the menu (which closes when an item is chosen).
  const [customOpen, setCustomOpen] = React.useState(false);
  const [customAt, setCustomAt] = React.useState("");
  const [customMin, setCustomMin] = React.useState("");
  const [isSetting, setIsSetting] = React.useState(false);

  const remind = (at: Date) =>
    messageService.remind(message.id, at.toISOString()).then(
      () => {
        void queryClient.invalidateQueries({ queryKey: ["reminders"] });
        toast.success("Reminder set", { description: `You will be reminded ${at.toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}.` });
        return true;
      },
      (error: unknown) => {
        toast.error("Could not set the reminder", { description: isApiError(error) ? error.message : undefined });
        return false;
      },
    );

  const setCustomReminder = async () => {
    const at = new Date(customAt);
    if (!customAt || Number.isNaN(at.getTime())) return;
    if (at.getTime() < Date.now() + MIN_LEAD_MS) {
      toast.error("Choose a time in the future");
      return;
    }
    setIsSetting(true);
    const ok = await remind(at);
    setIsSetting(false);
    if (ok) {
      setCustomOpen(false);
      setCustomAt("");
    }
  };

  return (
    <div
      className={cn(
        "flex items-center gap-0.5 rounded-lg border border-border bg-surface-raised p-0.5 shadow-sm",
      )}
    >
      <Dialog open={customOpen} onOpenChange={setCustomOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Remind me about this message</DialogTitle>
            <DialogDescription>It comes back to your notifications at the time you choose, up to a year ahead.</DialogDescription>
          </DialogHeader>
          <form
            noValidate // the browser would block a past time without a word; the check below says why
            className="space-y-3 px-5 py-4"
            onSubmit={(event) => {
              event.preventDefault();
              void setCustomReminder();
            }}
          >
            <label htmlFor="reminder-custom" className="text-xs font-medium text-fg">
              Date and time
            </label>
            <input
              id="reminder-custom"
              type="datetime-local"
              value={customAt}
              min={customMin}
              onChange={(event) => setCustomAt(event.target.value)}
              className="h-9 w-full rounded-md border border-border bg-surface px-2 text-sm text-fg"
            />
            <Button type="submit" variant="primary" size="sm" className="w-full" disabled={!customAt || isSetting}>
              Set reminder
            </Button>
          </form>
        </DialogContent>
      </Dialog>
      <EmojiPicker onSelect={handlers.onReact} align="end">
        <ToolbarButton label="Add reaction" shortcut="R">
          <SmilePlus />
        </ToolbarButton>
      </EmojiPicker>

      {canReply && (
        <ToolbarButton label="Reply in thread" shortcut="T" onClick={handlers.onReply}>
          <MessageSquareReply />
        </ToolbarButton>
      )}

      <ToolbarButton
        label={message.isSaved ? "Remove from saved" : "Save for later"}
        onClick={handlers.onToggleSave}
        className={cn(message.isSaved && "text-accent hover:text-accent")}
      >
        {message.isSaved ? <BookmarkCheck /> : <Bookmark />}
      </ToolbarButton>

      <ToolbarButton label="Copy text" onClick={handlers.onCopyText}>
        <Copy />
      </ToolbarButton>

      <DropdownMenu open={isMenuOpen} onOpenChange={onMenuOpenChange}>
        <DropdownMenuTrigger asChild>
          <ToolbarButton label="More actions">
            <MoreVertical />
          </ToolbarButton>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-52">
          {canManage && (
            <DropdownMenuItem onSelect={handlers.onEdit}>
              <Pencil />
              Edit message
            </DropdownMenuItem>
          )}
          <DropdownMenuItem onSelect={handlers.onTogglePin}>
            {message.isPinned ? <PinOff /> : <Pin />}
            {message.isPinned ? "Unpin from channel" : "Pin to channel"}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={handlers.onToggleSave}>
            {message.isSaved ? <BookmarkCheck /> : <Bookmark />}
            {message.isSaved ? "Remove from saved" : "Save message"}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={handlers.onCopyLink}>
            <Link2 />
            Copy link
          </DropdownMenuItem>
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>
              <AlarmClock />
              Remind me about this
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="w-48">
              {REMINDER_CHOICES.map((choice) => (
                <DropdownMenuItem
                  key={choice.label}
                  onSelect={() => void remind(choice.at())}
                >
                  {choice.label}
                </DropdownMenuItem>
              ))}
              <DropdownMenuSeparator />
              <DropdownMenuItem
                onSelect={() => {
                  setCustomMin(localInput(new Date(Date.now() + MIN_LEAD_MS)));
                  setCustomOpen(true);
                }}
              >
                Pick a date and time…
              </DropdownMenuItem>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>
              <Languages />
              Translate to
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="max-h-72 w-44 overflow-y-auto">
              {TRANSLATE_LANGUAGES.map((lang) => (
                <DropdownMenuItem key={lang.code} onSelect={() => handlers.onTranslate(lang.code)}>
                  {lang.label}
                </DropdownMenuItem>
              ))}
            </DropdownMenuSubContent>
          </DropdownMenuSub>
          <DropdownMenuItem onSelect={handlers.onMarkUnread}>
            <MailOpen />
            Mark unread from here
          </DropdownMenuItem>
          {canManage && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="danger" onSelect={handlers.onDelete}>
                <Trash2 />
                Delete message
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
