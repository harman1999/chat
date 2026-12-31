"use client";

import { Hash, KanbanSquare, Lock } from "lucide-react";
import { LABEL_COLOR_CLASSES } from "@/components/chat/board-dialog";
import { EmptyState, ErrorState } from "@/components/common";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Skeleton } from "@/components/ui/skeleton";
import { useConversationMap, useCurrentUserId, useMyCards, useOpenBoardCard } from "@/hooks";
import { cn } from "@/lib/utils";
import type { MyCard } from "@/services";

function today() {
  return new Date().toISOString().slice(0, 10);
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

  const assignedToMe = (data ?? []).filter((card) => card.assigneeId === me);
  const assignedByMe = (data ?? []).filter((card) => card.createdBy === me && card.assigneeId !== me);
  const onOpen = (card: MyCard) => openBoardCard(card.channelId, card.id);

  return (
    <div className="flex h-full min-h-0 flex-col bg-canvas">
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border bg-surface px-3 sm:px-4">
        <div className="min-w-0 flex-1">
          <h1 className="text-md font-semibold tracking-tight text-fg">Boards</h1>
          <p className="truncate text-2xs text-fg-subtle">Tasks assigned to you, and tasks you&apos;ve assigned to others</p>
        </div>
      </header>

      <ScrollArea className="min-h-0 flex-1">
        {isPending ? (
          <div className="mx-auto max-w-2xl space-y-2 p-3 sm:p-4" aria-hidden>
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
          <EmptyState
            icon={KanbanSquare}
            title="No tasks yet"
            description="Cards assigned to you, on any channel&apos;s board, show up here — along with ones you&apos;ve assigned to someone else."
          />
        ) : (
          <div className="mx-auto max-w-2xl space-y-5 p-3 sm:p-4">
            <Section title="Assigned to me" cards={assignedToMe} onOpen={onOpen} />
            <Section title="Assigned by me" cards={assignedByMe} onOpen={onOpen} />
          </div>
        )}
      </ScrollArea>
    </div>
  );
}
