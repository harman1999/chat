"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ListChecks, Loader2, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useCurrentUser } from "@/hooks";
import { boardService, channelService, playbookService } from "@/services";
import type { Playbook } from "@/services";
import type { BoardCard, BoardColumn } from "@/services";
import { cn } from "@/lib/utils";
import type { Channel } from "@/types";

const today = () => new Date().toISOString().slice(0, 10);
/** What a dragged card carries: its id. */
const DRAG_TYPE = "application/x-helix-card";
const select = "h-8 w-full rounded-md border border-border bg-surface px-2 text-xs text-fg";

/** The channel's task board: columns of cards. Cards are moved with a menu, not by dragging. */
export function BoardDialog({ conversation, open, onOpenChange }: { conversation: Channel; open: boolean; onOpenChange: (open: boolean) => void }) {
  const queryClient = useQueryClient();
  const key = ["board", conversation.id];
  const readOnly = conversation.isArchived;
  const { data: columns, isLoading, isError } = useQuery({ queryKey: key, queryFn: () => boardService.get(conversation.id), enabled: open });
  const { data: members } = useQuery({ queryKey: ["channel-members", conversation.id], queryFn: () => channelService.members(conversation.id), enabled: open });
  const [editing, setEditing] = useState<string | null>(null);
  const [newColumn, setNewColumn] = useState("");
  const [showPlaybooks, setShowPlaybooks] = useState(false);

  /** Runs a change, then shows the board as the server now has it. */
  const change = async (action: () => Promise<unknown>, failure: string) => {
    try {
      await action();
    } catch (error) {
      toast.error(failure, { description: (error as { message?: string })?.message });
    } finally {
      await queryClient.invalidateQueries({ queryKey: key });
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex h-[80vh] max-w-6xl flex-col">
        <DialogHeader>
          <DialogTitle>Board · {conversation.name}</DialogTitle>
          <Button type="button" variant="secondary" size="sm" className="absolute right-12 top-3" aria-expanded={showPlaybooks} onClick={() => setShowPlaybooks((on) => !on)}>
            <ListChecks /> Playbooks
          </Button>
          <DialogDescription>{readOnly ? "This channel is archived, so its board is read-only." : "Everyone in the channel can add and move cards."}</DialogDescription>
        </DialogHeader>
        {isLoading && <div className="grid flex-1 place-items-center"><Loader2 className="size-5 animate-spin text-fg-subtle" /></div>}
        {isError && <p className="p-5 text-sm text-danger">The board could not be loaded.</p>}
        {columns && (
          <div className="flex min-h-0 flex-1 gap-3 overflow-x-auto p-4">
            {columns.map((column) => (
              <Column key={column.id} column={column} columns={columns} readOnly={readOnly} editing={editing} setEditing={setEditing}
                members={members ?? []} channelId={conversation.id} change={change} />
            ))}
            {showPlaybooks && <Playbooks channelId={conversation.id} readOnly={readOnly} change={change} onRan={() => setShowPlaybooks(false)} />}
            {!readOnly && (
              <form className="flex w-56 shrink-0 flex-col gap-2" onSubmit={(event) => {
                event.preventDefault();
                const name = newColumn.trim();
                if (name) void change(() => boardService.addColumn(conversation.id, name), "Could not add the column").then(() => setNewColumn(""));
              }}>
                <Input aria-label="New column name" placeholder="New column" maxLength={60} value={newColumn} onChange={(event) => setNewColumn(event.target.value)} />
                <Button type="submit" variant="secondary" size="sm" disabled={!newColumn.trim()}><Plus /> Add column</Button>
              </form>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

type Change = (action: () => Promise<unknown>, failure: string) => Promise<void>;

function Column({ column, columns, readOnly, editing, setEditing, members, channelId, change }: {
  column: BoardColumn; columns: BoardColumn[]; readOnly: boolean; editing: string | null; setEditing: (id: string | null) => void;
  members: { id: string; displayName?: string; name?: string }[]; channelId: string; change: Change;
}) {
  const [title, setTitle] = useState("");
  const [name, setName] = useState<string | null>(null);
  const [over, setOver] = useState(false);
  return (
    <section aria-label={column.name} className={cn("flex w-64 shrink-0 flex-col rounded-lg bg-surface-sunken p-2", over && "ring-2 ring-accent")}
      onDragOver={(event) => { if (!readOnly && event.dataTransfer.types.includes(DRAG_TYPE)) { event.preventDefault(); setOver(true); } }}
      onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false); }}
      onDrop={(event) => {
        setOver(false);
        const cardId = event.dataTransfer.getData(DRAG_TYPE);
        if (readOnly || !cardId) return;
        event.preventDefault();
        // Dropped on a card: take its place. Dropped on the column: go to the end.
        const overId = (event.target as HTMLElement).closest<HTMLElement>("[data-card-id]")?.dataset.cardId;
        const others = column.cards.filter((card) => card.id !== cardId);
        const index = overId ? others.findIndex((card) => card.id === overId) : -1;
        void change(() => boardService.updateCard(channelId, cardId, { columnId: column.id, position: index === -1 ? others.length : index }), "Could not move the card");
      }}>
      <header className="mb-2 flex items-center gap-1 px-1">
        {name === null ? (
          <button type="button" disabled={readOnly} className="flex-1 truncate text-left text-sm font-semibold" onClick={() => setName(column.name)}>
            {column.name} <span className="font-normal text-fg-subtle">{column.cards.length}</span>
          </button>
        ) : (
          <Input autoFocus aria-label="Column name" className="h-7 flex-1 text-sm" value={name} maxLength={60} onChange={(event) => setName(event.target.value)}
            onKeyDown={(event) => { if (event.key === "Escape") setName(null); }}
            onBlur={() => { const next = name.trim(); setName(null); if (next && next !== column.name) void change(() => boardService.renameColumn(channelId, column.id, next), "Could not rename the column"); }} />
        )}
        {!readOnly && column.cards.length === 0 && (
          <Button variant="ghost" size="icon-sm" aria-label={`Remove column ${column.name}`} onClick={() => void change(() => boardService.removeColumn(channelId, column.id), "Could not remove the column")}><Trash2 /></Button>
        )}
      </header>
      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto">
        {column.cards.map((card) => (
          <Card key={card.id} card={card} columnId={column.id} columns={columns} readOnly={readOnly} open={editing === card.id}
            setOpen={(on) => setEditing(on ? card.id : null)} members={members} channelId={channelId} change={change} />
        ))}
      </div>
      {!readOnly && (
        <form className="mt-2 flex gap-1" onSubmit={(event) => {
          event.preventDefault();
          const text = title.trim();
          if (text) void change(() => boardService.addCard(channelId, column.id, text), "Could not add the card").then(() => setTitle(""));
        }}>
          <Input aria-label={`New card in ${column.name}`} className="h-8 text-xs" placeholder="Add a card" maxLength={200} value={title} onChange={(event) => setTitle(event.target.value)} />
          <Button type="submit" size="icon-sm" variant="secondary" aria-label="Add card" disabled={!title.trim()}><Plus /></Button>
        </form>
      )}
    </section>
  );
}

function Card({ card, columnId, columns, readOnly, open, setOpen, members, channelId, change }: {
  card: BoardCard; columnId: string; columns: BoardColumn[]; readOnly: boolean; open: boolean; setOpen: (open: boolean) => void;
  members: { id: string; displayName?: string; name?: string }[]; channelId: string; change: Change;
}) {
  const [draft, setDraft] = useState({ title: card.title, description: card.description, assigneeId: card.assigneeId ?? "", dueDate: card.dueDate ?? "" });
  const overdue = card.dueDate !== null && card.dueDate < today();
  if (!open) {
    return (
      <button type="button" data-card-id={card.id} draggable={!readOnly}
        onDragStart={(event) => { event.dataTransfer.setData(DRAG_TYPE, card.id); event.dataTransfer.effectAllowed = "move"; }}
        onClick={() => { setDraft({ title: card.title, description: card.description, assigneeId: card.assigneeId ?? "", dueDate: card.dueDate ?? "" }); setOpen(true); }}
        className="rounded-md border border-border bg-surface p-2 text-left text-sm shadow-sm hover:bg-surface-hover">
        <div className="break-words">{card.title}</div>
        {(card.assigneeName || card.dueDate || card.commentCount > 0) && (
          <div className="mt-1 flex justify-between gap-2 text-2xs text-fg-subtle">
            <span className="truncate">{card.assigneeName ?? ""}</span>
            {card.commentCount > 0 && <span>{card.commentCount} {card.commentCount === 1 ? "comment" : "comments"}</span>}
            {card.dueDate && <span className={cn(overdue && "font-semibold text-danger")}>{overdue ? "Overdue · " : "Due "}{card.dueDate}</span>}
          </div>
        )}
      </button>
    );
  }
  return (
    <form className="flex flex-col gap-1.5 rounded-md border border-accent bg-surface p-2" onSubmit={(event) => {
      event.preventDefault();
      const title = draft.title.trim();
      if (!title) return;
      void change(() => boardService.updateCard(channelId, card.id, { title, description: draft.description, assigneeId: draft.assigneeId || null, dueDate: draft.dueDate || null }), "Could not save the card");
      setOpen(false);
    }}>
      <Input aria-label="Title" className="h-8 text-sm" value={draft.title} maxLength={200} disabled={readOnly} onChange={(event) => setDraft({ ...draft, title: event.target.value })} />
      <textarea aria-label="Description" rows={3} maxLength={4000} disabled={readOnly} value={draft.description} placeholder="Description"
        className="w-full rounded-md border border-border bg-surface p-2 text-xs" onChange={(event) => setDraft({ ...draft, description: event.target.value })} />
      <select aria-label="Assigned to" className={select} disabled={readOnly} value={draft.assigneeId} onChange={(event) => setDraft({ ...draft, assigneeId: event.target.value })}>
        <option value="">Nobody</option>
        {members.map((member) => <option key={member.id} value={member.id}>{member.displayName ?? member.name ?? member.id}</option>)}
      </select>
      <Input aria-label="Due date" type="date" className="h-8 text-xs" disabled={readOnly} value={draft.dueDate} onChange={(event) => setDraft({ ...draft, dueDate: event.target.value })} />
      {!readOnly && (
        <select aria-label="Move to" className={select} value={columnId} onChange={(event) => { setOpen(false); void change(() => boardService.updateCard(channelId, card.id, { columnId: event.target.value }), "Could not move the card"); }}>
          {columns.map((column) => <option key={column.id} value={column.id}>Move to: {column.name}</option>)}
        </select>
      )}
      <Comments channelId={channelId} cardId={card.id} readOnly={readOnly} />
      <div className="flex gap-1">
        {!readOnly && <Button type="submit" size="sm" className="flex-1">Save</Button>}
        <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(false)}>{readOnly ? "Close" : "Cancel"}</Button>
        {!readOnly && <Button type="button" size="icon-sm" variant="ghost" aria-label="Delete card" onClick={() => void change(() => boardService.removeCard(channelId, card.id), "Could not delete the card")}><Trash2 /></Button>}
      </div>
    </form>
  );
}

/** A card's comments, oldest first, with a box to add one. Refreshes when the board does. */
function Comments({ channelId, cardId, readOnly }: { channelId: string; cardId: string; readOnly: boolean }) {
  const queryClient = useQueryClient();
  const { data: me } = useCurrentUser();
  const key = ["board", channelId, "comments", cardId];
  const { data: comments } = useQuery({ queryKey: key, queryFn: () => boardService.comments(channelId, cardId) });
  const [text, setText] = useState("");
  const run = async (action: () => Promise<unknown>, failure: string) => {
    try {
      await action();
    } catch (error) {
      toast.error(failure, { description: (error as { message?: string })?.message });
    } finally {
      await queryClient.invalidateQueries({ queryKey: ["board", channelId] });
    }
  };
  return (
    <div className="flex flex-col gap-1.5 border-t border-border pt-1.5" aria-label="Comments">
      {(comments ?? []).map((comment) => (
        <div key={comment.id} className="rounded bg-surface-sunken p-1.5 text-xs">
          <div className="flex items-center justify-between gap-1 text-2xs text-fg-subtle">
            <span className="truncate font-semibold">{comment.authorName ?? "Someone"}</span>
            {!readOnly && comment.authorId === me?.id && (
              <button type="button" aria-label="Delete comment" className="hover:text-danger" onClick={() => void run(() => boardService.removeComment(channelId, cardId, comment.id), "Could not delete the comment")}><Trash2 className="size-3" /></button>
            )}
          </div>
          <p className="whitespace-pre-wrap break-words">{comment.body}</p>
        </div>
      ))}
      {!readOnly && (
        <div className="flex gap-1">
          <Input aria-label="Write a comment" className="h-8 text-xs" placeholder="Write a comment" maxLength={2000} value={text} onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== "Enter") return;
              event.preventDefault();
              const body = text.trim();
              if (body) void run(() => boardService.addComment(channelId, cardId, body), "Could not add the comment").then(() => setText(""));
            }} />
        </div>
      )}
    </div>
  );
}

/** The workspace's playbooks: run one here (a card per step), or make a new one. */
function Playbooks({ channelId, readOnly, change, onRan }: { channelId: string; readOnly: boolean; change: Change; onRan: () => void }) {
  const queryClient = useQueryClient();
  const { data: me } = useCurrentUser();
  const { data: playbooks } = useQuery({ queryKey: ["playbooks"], queryFn: () => playbookService.list() });
  const [name, setName] = useState("");
  const [steps, setSteps] = useState("");
  const lines = steps.split("\n").map((line) => line.trim()).filter(Boolean);
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["playbooks"] });
  const attempt = async (action: () => Promise<unknown>, failure: string) => {
    try {
      await action();
      return true;
    } catch (error) {
      toast.error(failure, { description: (error as { message?: string })?.message });
      return false;
    }
  };
  return (
    <section aria-label="Playbooks" className="flex w-72 shrink-0 flex-col gap-2 rounded-lg border border-border bg-surface p-2">
      <h3 className="px-1 text-sm font-semibold">Playbooks</h3>
      <p className="px-1 text-2xs text-fg-subtle">Running one adds a card for each step to the first column.</p>
      <div className="flex min-h-0 flex-col gap-1.5 overflow-y-auto">
        {(playbooks ?? []).length === 0 && <p className="px-1 text-xs text-fg-subtle">No playbooks yet.</p>}
        {(playbooks ?? []).map((playbook: Playbook) => (
          <div key={playbook.id} className="rounded-md border border-border p-1.5">
            <div className="flex items-center gap-1">
              <span className="flex-1 truncate text-sm font-medium">{playbook.name}</span>
              {!readOnly && <Button type="button" size="sm" variant="secondary" aria-label={`Run ${playbook.name}`}
                onClick={() => void change(() => playbookService.run(channelId, playbook.id), "Could not run the playbook").then(onRan)}>Run</Button>}
              {playbook.createdBy === me?.id && <Button type="button" size="icon-sm" variant="ghost" aria-label={`Delete ${playbook.name}`}
                onClick={() => void attempt(() => playbookService.remove(playbook.id), "Could not delete the playbook").then(refresh)}><Trash2 /></Button>}
            </div>
            <p className="text-2xs text-fg-subtle">{playbook.steps.length} {playbook.steps.length === 1 ? "step" : "steps"}</p>
          </div>
        ))}
      </div>
      <form className="flex flex-col gap-1.5 border-t border-border pt-2" onSubmit={(event) => {
        event.preventDefault();
        if (!name.trim() || lines.length === 0) return;
        void attempt(() => playbookService.create(name.trim(), lines), "Could not save the playbook").then((saved) => { if (saved) { setName(""); setSteps(""); } void refresh(); });
      }}>
        <Input aria-label="Playbook name" className="h-8 text-xs" placeholder="New playbook name" maxLength={80} value={name} onChange={(event) => setName(event.target.value)} />
        <textarea aria-label="Playbook steps" rows={4} className="w-full rounded-md border border-border bg-surface p-2 text-xs" placeholder="One step per line" value={steps} onChange={(event) => setSteps(event.target.value)} />
        <Button type="submit" size="sm" variant="secondary" disabled={!name.trim() || lines.length === 0}>Save playbook</Button>
      </form>
    </section>
  );
}
