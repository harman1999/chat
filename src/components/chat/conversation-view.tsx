"use client";

import { useQuery } from "@tanstack/react-query";
import { MessagesSquare } from "lucide-react";
import { useEffect, useState } from "react";
import { EmptyState } from "@/components/common";
import { channelService } from "@/services";
import { Skeleton } from "@/components/ui/skeleton";
import { useActiveConversation, useMarkConversationRead, useReadReceipts } from "@/hooks";
import { useMessageStore, useSettingsStore, useUIStore, useWorkspaceStore } from "@/store";
import { BoardView } from "./board-dialog";
import { ChannelHeader } from "./channel-header";
import { MessageComposer } from "./composer/message-composer";
import { MessageList } from "./message-list";
import { MessageListSkeleton } from "./message-skeleton";
import { TypingIndicator } from "./typing-indicator";

/** Stable empty array so the typing selector never returns a fresh reference. */
const EMPTY: string[] = [];

/** The centre column: header, scrolling history, typing row and composer — or, in board view, the channel's task board instead. */
export function ConversationView() {
  const { data: conversation, isPending } = useActiveConversation();
  const typingUserIds = useMessageStore(
    (state) => state.typingByChannel[conversation?.id ?? ""] ?? EMPTY,
  );
  const showTypingIndicators = useSettingsStore((state) => state.messages.showTypingIndicators);
  useMarkConversationRead(conversation?.id);
  useReadReceipts(conversation?.id);

  const [isBoardView, setIsBoardView] = useState(false);
  const [boardCardId, setBoardCardId] = useState<string | null>(null);
  // Switching channels always lands back on chat — adjusted during render (React's documented way
  // to react to a prop change) rather than in an effect, so it takes effect before the first paint.
  const [shownFor, setShownFor] = useState(conversation?.id);
  if (conversation?.id !== shownFor) {
    setShownFor(conversation?.id);
    setIsBoardView(false);
    setBoardCardId(null);
  }
  const pendingBoardCard = useUIStore((state) => state.pendingBoardCard);
  const setPendingBoardCard = useUIStore((state) => state.setPendingBoardCard);
  /** Arriving from "My tasks" for this channel: open its board on that card, then clear the signal. */
  useEffect(() => {
    if (!conversation || pendingBoardCard?.channelId !== conversation.id) return;
    const cardId = pendingBoardCard.cardId;
    queueMicrotask(() => {
      setBoardCardId(cardId);
      setIsBoardView(true);
      setPendingBoardCard(null);
    });
  }, [pendingBoardCard, conversation, setPendingBoardCard]);

  // Someone in no channel and no direct message has nothing to open. A query with no id to ask about stays
  // "pending" forever, which showed a loading skeleton for good; once both lists are in and empty, say so.
  const workspaceId = useWorkspaceStore((state) => state.workspaceId);
  const activeId = useWorkspaceStore((state) => state.activeConversationId);
  const channels = useQuery({ queryKey: ["channels", workspaceId], queryFn: () => channelService.listChannels(workspaceId), enabled: Boolean(workspaceId) });
  const directMessages = useQuery({ queryKey: ["dms", workspaceId], queryFn: () => channelService.listDirectMessages(workspaceId), enabled: Boolean(workspaceId) });
  const hasNothing = !activeId && channels.isSuccess && directMessages.isSuccess && channels.data.length === 0 && directMessages.data.length === 0;

  if (isPending && !hasNothing) {
    return (
      <div className="flex h-full min-h-0 flex-col bg-surface">
        <div className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-4">
          <Skeleton className="h-3.5 w-28 rounded-full" />
          <Skeleton className="hidden h-2.5 w-52 rounded-full md:block" />
        </div>
        <MessageListSkeleton />
      </div>
    );
  }

  if (!conversation) {
    return (
      <div className="flex h-full items-center justify-center bg-surface">
        <EmptyState
          icon={MessagesSquare}
          title={hasNothing ? "You are not in any channels yet" : "No conversation selected"}
          description={hasNothing ? "Use “Add channels” in the sidebar to browse and join one, or ask an administrator to add you." : "Pick a channel or direct message from the sidebar to get started."}
        />
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col bg-surface">
      <ChannelHeader conversation={conversation} isBoardView={isBoardView} onToggleBoard={() => setIsBoardView((on) => !on)} />
      {isBoardView ? (
        <BoardView key={conversation.id} conversation={conversation} initialCardId={boardCardId} onBack={() => setIsBoardView(false)} />
      ) : (
        <>
          <MessageList conversation={conversation} />
          <div className="px-3 sm:px-4">
            <TypingIndicator userIds={showTypingIndicators ? typingUserIds : EMPTY} />
          </div>
          <MessageComposer conversation={conversation} />
        </>
      )}
    </div>
  );
}
