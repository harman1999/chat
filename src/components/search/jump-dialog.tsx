"use client";

import { Hash, Lock } from "lucide-react";
import { useMemo, useState } from "react";
import { UnreadBadge, UserAvatar } from "@/components/common";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Kbd } from "@/components/ui/kbd";
import { useConversationMap, useCurrentUserId, useUserMap } from "@/hooks";
import { rankConversations } from "@/lib/conversation-order";
import { cn } from "@/lib/utils";
import { useUIStore, useWorkspaceStore } from "@/store";

const MOST = 40;

/** "Jump to a conversation" (Ctrl/Cmd+J): type part of a channel or person's name, Enter to go there. */
export function JumpDialog() {
  const isOpen = useUIStore((state) => state.isJumpOpen);
  const setOpen = useUIStore((state) => state.setJumpOpen);
  const setActive = useWorkspaceStore((state) => state.setActiveConversation);
  const conversations = useConversationMap();
  const usersById = useUserMap();
  const me = useCurrentUserId();

  const [term, setTerm] = useState("");
  const [cursor, setCursor] = useState(0);

  const items = useMemo(
    () =>
      Object.values(conversations).map((channel) => {
        const people = (channel.participantIds ?? []).map((id) => usersById[id]).filter(Boolean);
        const other = people.find((person) => person.id !== me) ?? people[0];
        const isDm = channel.kind === "dm" || channel.kind === "group_dm";
        const label = isDm && other && channel.kind === "dm" ? (other.id === me ? `${other.displayName} (you)` : other.displayName) : channel.name;
        return { channel, label, person: channel.kind === "dm" ? other : undefined };
      }),
    [conversations, usersById, me],
  );
  const shown = useMemo(() => rankConversations(items, term).slice(0, MOST), [items, term]);
  const active = Math.min(cursor, Math.max(0, shown.length - 1));

  const close = () => {
    setOpen(false);
    setTerm("");
    setCursor(0);
  };
  const go = (index: number) => {
    const item = shown[index];
    if (!item) return;
    setActive(item.channel.id);
    close();
  };

  return (
    <Dialog open={isOpen} onOpenChange={(open) => (open ? setOpen(true) : close())}>
      <DialogContent
        showClose={false}
        className="top-[10vh] max-w-xl translate-y-0 overflow-hidden p-0"
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" && shown.length) { event.preventDefault(); setCursor((active + 1) % shown.length); }
          if (event.key === "ArrowUp" && shown.length) { event.preventDefault(); setCursor((active - 1 + shown.length) % shown.length); }
          if (event.key === "Enter") { event.preventDefault(); go(active); }
        }}
      >
        <DialogTitle className="sr-only">Jump to a conversation</DialogTitle>
        <DialogDescription className="sr-only">Type part of a channel or person&apos;s name, then press Enter.</DialogDescription>
        <div className="flex h-12 items-center gap-2.5 border-b border-border px-4">
          <input
            autoFocus
            type="text"
            role="combobox"
            aria-expanded={shown.length > 0}
            aria-controls="jump-results"
            aria-label="Jump to a conversation"
            value={term}
            onChange={(event) => { setTerm(event.target.value); setCursor(0); }}
            placeholder="Jump to a channel or person"
            className="h-full min-w-0 flex-1 bg-transparent text-md text-fg outline-none placeholder:text-fg-subtle"
          />
          <Kbd>Esc</Kbd>
        </div>
        <div id="jump-results" role="listbox" aria-label="Conversations" className="max-h-[52vh] overflow-y-auto scrollbar-thin p-1.5">
          {shown.length === 0 ? (
            <p className="px-3 py-6 text-center text-sm text-fg-muted">Nothing matches “{term.trim()}”.</p>
          ) : (
            shown.map((item, index) => {
              const { channel } = item;
              const Glyph = channel.kind === "private" ? Lock : Hash;
              return (
                <button
                  key={channel.id}
                  type="button"
                  role="option"
                  aria-selected={index === active}
                  onClick={() => go(index)}
                  onMouseMove={() => setCursor(index)}
                  className={cn(
                    "flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-sm text-fg",
                    index === active ? "bg-accent-subtle text-accent-subtle-fg" : "hover:bg-surface-hover",
                  )}
                >
                  {item.person ? <UserAvatar user={item.person} size="xs" /> : channel.kind === "group_dm" ? <span className="grid size-5 place-items-center rounded-[5px] border border-border text-[0.625rem] font-semibold">{channel.participantIds?.length ?? 0}</span> : <Glyph className="size-4 text-fg-subtle" aria-hidden />}
                  <span className="min-w-0 flex-1 truncate">{item.label}</span>
                  {channel.mentionCount > 0 ? <UnreadBadge count={channel.mentionCount} /> : channel.unreadCount > 0 && !channel.isMuted ? <UnreadBadge count={channel.unreadCount} tone="unread" /> : null}
                </button>
              );
            })
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
