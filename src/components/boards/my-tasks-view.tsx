"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Hash, KanbanSquare, Lock, Plus } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { AssigneePicker, LABEL_COLOR_CLASSES } from "@/components/chat/board-dialog";
import { EmptyState, ErrorState } from "@/components/common";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Skeleton } from "@/components/ui/skeleton";
import { useConversationMap, useCurrentUserId, useMyCards, useOpenBoardCard, useUsers } from "@/hooks";
import { boardService, channelService } from "@/services";
import { cn } from "@/lib/utils";
import type { MyCard } from "@/services";

function today() {
  return new Date().toISOString().slice(0, 10);
}

type NewTaskMode = "channel" | "person";

/**
 * Two ways in: pick a channel's board directly, or pick a person and let the task land on your
 * direct message with them — the natural "board" for something that's just between the two of you,
 * with no channel to choose and no one to add, since a DM is already just you and them.
 */
function NewTaskForm({ onDone }: { onDone: () => void }) {
  const queryClient = useQueryClient();
  const conversations = useConversationMap();
  const me = useCurrentUserId();
  const { data: users } = useUsers();
  const channels = Object.values(conversations)
    .filter((c) => (c.kind === "public" || c.kind === "private") && !c.isArchived)
    .sort((a, b) => a.name.localeCompare(b.name));
  const people = (users ?? []).filter((u) => !u.isBot).sort((a, b) => a.displayName.localeCompare(b.displayName));
  const [mode, setMode] = useState<NewTaskMode>("channel");
  const [channelId, setChannelId] = useState(channels[0]?.id ?? "");
  const [personIds, setPersonIds] = useState<string[]>(me ? [me] : []);
  const [title, setTitle] = useState("");
  const [assigneeIds, setAssigneeIds] = useState<string[]>(me ? [me] : []);
  const [busy, setBusy] = useState(false);
  // Who can be assigned isn't limited to the channel's current members — picking someone else
  // just means they get added to that channel too, so they can actually open what they're assigned.
  const { data: members } = useQuery({
    queryKey: ["channel-members", channelId],
    queryFn: () => channelService.members(channelId),
    enabled: mode === "channel" && Boolean(channelId),
  });
  const notYetInChannel = assigneeIds.filter((id) => !(members ?? []).some((member) => member.id === id));
  const channel = conversations[channelId];
  const ready = mode === "channel" ? Boolean(channelId) : personIds.length > 0;

  /** Puts a card on one target channel, assigned to the given people. */
  const place = async (targetChannelId: string, targetAssigneeIds: string[]) => {
    const columns = await boardService.get(targetChannelId);
    const { id } = await boardService.addCard(targetChannelId, columns[0].id, title.trim());
    if (targetAssigneeIds.length) await boardService.updateCard(targetChannelId, id, { assigneeIds: targetAssigneeIds });
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!ready || !title.trim()) return;
    setBusy(true);
    try {
      if (mode === "channel") {
        if (notYetInChannel.length) await channelService.addMembers(channelId, notYetInChannel);
        await place(channelId, assigneeIds);
        await queryClient.invalidateQueries({ queryKey: ["channel-members", channelId] });
      } else {
        // A DM is only ever between two people, so picking several makes one copy of the task per
        // person, each on your DM with them — not one card several people couldn't all see.
        for (const personId of personIds) {
          const dm = await channelService.openDirectMessage(personId);
          await place(dm.id, [personId]); // the whole point of this mode: it's a task for them
        }
      }
      await queryClient.invalidateQueries({ queryKey: ["my-cards"] });
      onDone();
    } catch (error) {
      toast.error("Could not add the task", { description: (error as { message?: string })?.message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className="mx-auto flex max-w-2xl flex-col gap-2 rounded-lg border border-border bg-surface p-3">
      <div className="flex gap-1" role="tablist" aria-label="Add a task by">
        <Button type="button" role="tab" aria-selected={mode === "channel"} size="sm" variant={mode === "channel" ? "secondary" : "ghost"} onClick={() => setMode("channel")}>Channel</Button>
        <Button type="button" role="tab" aria-selected={mode === "person"} size="sm" variant={mode === "person" ? "secondary" : "ghost"} onClick={() => setMode("person")}>Person</Button>
      </div>

      {mode === "channel" ? (
        <div className="flex flex-col gap-2">
          <div className="flex flex-col gap-2 sm:flex-row">
            <select aria-label="Board" value={channelId} onChange={(event) => setChannelId(event.target.value)}
              className="h-8 rounded-md border border-border bg-surface px-2 text-xs text-fg sm:w-36">
              {channels.length === 0 && <option value="">No channels available</option>}
              {channels.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
            <Input aria-label="Task title" placeholder="New task" maxLength={200} value={title} onChange={(event) => setTitle(event.target.value)} className="h-8 flex-1 text-xs" autoFocus />
          </div>
          <AssigneePicker people={people.map((person) => ({ id: person.id, label: person.id === me ? "Me" : person.displayName }))}
            selectedIds={assigneeIds} onChange={setAssigneeIds} />
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          <Input aria-label="Task title" placeholder="New task" maxLength={200} value={title} onChange={(event) => setTitle(event.target.value)} className="h-8 text-xs" autoFocus />
          <AssigneePicker people={people.map((person) => ({ id: person.id, label: person.id === me ? "Me" : person.displayName }))}
            selectedIds={personIds} onChange={setPersonIds} />
        </div>
      )}

      {mode === "channel" && notYetInChannel.length > 0 && channel && (
        <p className="text-2xs text-fg-subtle">
          {notYetInChannel.map((id) => people.find((p) => p.id === id)?.displayName).filter(Boolean).join(", ")}
          {notYetInChannel.length === 1 ? " isn't" : " aren't"} in {channel.name} yet — adding this task will add {notYetInChannel.length === 1 ? "them" : "them all"} to the channel too.
        </p>
      )}
      {mode === "person" && personIds.length > 0 && (
        <p className="text-2xs text-fg-subtle">
          {personIds.length === 1 && personIds[0] === me
            ? "Goes on your personal notes space, assigned to you."
            : personIds.length === 1
              ? "Goes on your direct message with them, assigned to them."
              : `Makes ${personIds.length} copies of this task, one on your direct message with each person, assigned to them.`}
        </p>
      )}

      <div className="flex justify-end gap-1">
        <Button type="button" size="sm" variant="ghost" onClick={onDone}>Cancel</Button>
        <Button type="submit" size="sm" disabled={!ready || !title.trim() || busy}>Add task</Button>
      </div>
    </form>
  );
}

function TaskRow({ card, onOpen }: { card: MyCard; onOpen: () => void }) {
  const conversation = useConversationMap()[card.channelId];
  const isChannel = conversation?.kind === "public" || conversation?.kind === "private";
  const Glyph = conversation?.kind === "private" ? Lock : Hash;
  const overdue = card.dueDate !== null && card.dueDate < today();

  return (
    <button
      type="button"
      onClick={onOpen}
      className="flex w-full flex-col gap-1.5 rounded-lg border border-border bg-surface px-3 py-2.5 text-left transition-colors hover:border-border-strong hover:bg-surface-hover"
    >
      <div className="flex items-center gap-1.5 text-xs text-fg-subtle">
        {isChannel && <Glyph className="size-3 shrink-0" aria-hidden />}
        <span className="truncate font-medium">{conversation?.name ?? card.channelName}</span>
        <span aria-hidden>·</span>
        <span className="truncate">{card.columnName}</span>
        {card.dueDate && (
          <span className={cn("ml-auto shrink-0 font-medium", overdue ? "text-danger" : "text-fg-subtle")}>
            Due {card.dueDate}
          </span>
        )}
      </div>
      <p className="text-sm font-medium text-fg">{card.title}</p>
      {card.assignees.length > 0 && (
        <p className="truncate text-2xs text-fg-subtle">{card.assignees.map((a) => a.displayName).join(", ")}</p>
      )}
      {(card.labels.length > 0 || card.checklistTotal > 0) && (
        <div className="flex flex-wrap items-center gap-1.5">
          {card.labels.map((label) => (
            <span key={label.id} className={cn("rounded-full px-1.5 py-0.5 text-[0.625rem] font-medium text-white", LABEL_COLOR_CLASSES[label.color])}>
              {label.name}
            </span>
          ))}
          {card.checklistTotal > 0 && (
            <span className={cn("text-2xs font-medium", card.checklistDone === card.checklistTotal ? "text-success" : "text-fg-subtle")}>
              {card.checklistDone}/{card.checklistTotal}
            </span>
          )}
        </div>
      )}
    </button>
  );
}

function Section({ title, cards, onOpen }: { title: string; cards: MyCard[]; onOpen: (card: MyCard) => void }) {
  if (cards.length === 0) return null;
  return (
    <section className="space-y-2">
      <h2 className="px-0.5 text-xs font-semibold uppercase tracking-wide text-fg-subtle">{title} · {cards.length}</h2>
      <div className="space-y-2">
        {cards.map((card) => <TaskRow key={card.id} card={card} onOpen={() => onOpen(card)} />)}
      </div>
    </section>
  );
}

/** Every board card, across every channel, assigned to you or that you handed to someone else. */
export function MyTasksView() {
  const { data, isPending, isError, refetch } = useMyCards();
  const me = useCurrentUserId();
  const openBoardCard = useOpenBoardCard();
  const [adding, setAdding] = useState(false);

  const assignedToMe = (data ?? []).filter((card) => card.assignees.some((a) => a.id === me));
  const assignedByMe = (data ?? []).filter((card) => card.createdBy === me && !card.assignees.some((a) => a.id === me));
  const onOpen = (card: MyCard) => openBoardCard(card.channelId, card.id);

  return (
    <div className="flex h-full min-h-0 flex-col bg-canvas">
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border bg-surface px-3 sm:px-4">
        <div className="min-w-0 flex-1">
          <h1 className="text-md font-semibold tracking-tight text-fg">Boards</h1>
          <p className="truncate text-2xs text-fg-subtle">Tasks assigned to you, and tasks you&apos;ve assigned to others</p>
        </div>
        <Button type="button" size="sm" variant="secondary" aria-expanded={adding} onClick={() => setAdding((on) => !on)}>
          <Plus /> New task
        </Button>
      </header>

      <ScrollArea className="min-h-0 flex-1">
        <div className="mx-auto max-w-2xl p-3 sm:p-4">
          {adding && (
            <div className="mb-4">
              <NewTaskForm onDone={() => setAdding(false)} />
            </div>
          )}
          {isPending ? (
            <div className="space-y-2" aria-hidden>
              {[0, 1, 2].map((row) => (
                <div key={row} className="space-y-2 rounded-lg border border-border bg-surface p-3">
                  <Skeleton className="h-2.5 w-32 rounded-full" />
                  <Skeleton className="h-3 w-2/3 rounded-full" />
                </div>
              ))}
            </div>
          ) : isError ? (
            <ErrorState title="Tasks could not be loaded" description="Your tasks are temporarily unavailable." onRetry={() => refetch()} />
          ) : assignedToMe.length === 0 && assignedByMe.length === 0 ? (
            !adding && (
              <EmptyState
                icon={KanbanSquare}
                title="No tasks yet"
                description="Cards assigned to you, on any channel's board, show up here — along with ones you've assigned to someone else."
                action={<Button type="button" size="sm" onClick={() => setAdding(true)}><Plus /> New task</Button>}
              />
            )
          ) : (
            <div className="space-y-5">
              <Section title="Assigned to me" cards={assignedToMe} onOpen={onOpen} />
              <Section title="Assigned by me" cards={assignedByMe} onOpen={onOpen} />
            </div>
          )}
        </div>
      </ScrollArea>
    </div>
  );
}
