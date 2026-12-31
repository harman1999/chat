"use client";

import {
  Archive,
  Bell,
  BellOff,
  Hash,
  Info,
  KanbanSquare,
  Loader2,
  LogOut,
  Lock,
  MoreHorizontal,
  PanelRight,
  Phone,
  Pin,
  Star,
  UserPlus,
  Video,
} from "lucide-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { UserAvatar } from "@/components/common";
import { BoardDialog } from "./board-dialog";
import { CategoryMenu } from "./category-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { Hint } from "@/components/ui/tooltip";
import { useCurrentUser, useUserMap } from "@/hooks";
import { callManager, callService, channelService } from "@/services";
import { cn } from "@/lib/utils";
import { formatMembers } from "@/lib/format";
import { useCallStore, useUIStore, useWorkspaceStore } from "@/store";
import type { Channel } from "@/types";

export function ChannelHeader({ conversation }: { conversation: Channel }) {
  const openRightPanel = useUIStore((state) => state.openRightPanel);
  const toggleRightPanel = useUIStore((state) => state.toggleRightPanel);
  const setDetailsSheetOpen = useUIStore((state) => state.setDetailsSheetOpen);

  const usersById = useUserMap();
  const queryClient = useQueryClient();
  const setActiveConversation = useWorkspaceStore((state) => state.setActiveConversation);
  const setAddPeopleOpen = useUIStore((state) => state.setAddPeopleOpen);

  const [isFavorite, setIsFavorite] = useState(conversation.isFavorite);
  const [isMuted, setIsMuted] = useState(conversation.isMuted);
  const [isBoardOpen, setBoardOpen] = useState(false);
  const [boardCardId, setBoardCardId] = useState<string | null>(null);
  const pendingBoardCard = useUIStore((state) => state.pendingBoardCard);
  const setPendingBoardCard = useUIStore((state) => state.setPendingBoardCard);
  /** Arriving from "My tasks" for this channel: open its board on that card, then clear the signal. */
  useEffect(() => {
    if (pendingBoardCard?.channelId !== conversation.id) return;
    const cardId = pendingBoardCard.cardId;
    queueMicrotask(() => {
      setBoardCardId(cardId);
      setBoardOpen(true);
      setPendingBoardCard(null);
    });
  }, [pendingBoardCard, conversation.id, setPendingBoardCard]);
  const { data: me } = useCurrentUser();
  const callStatus = useCallStore((state) => state.status);
  const callChannel = useCallStore((state) => state.channelId);
  const announced = useCallStore((state) => state.rosters[conversation.id]);
  // Who is in this channel's call: what was last announced, else asked once when the channel opens.
  const { data: asked } = useQuery({ queryKey: ["call", conversation.id], queryFn: () => callService.participants(conversation.id), staleTime: 15_000 });
  const inCall = (announced ?? asked ?? []).length;
  const inThisCall = callStatus !== "idle" && callChannel === conversation.id;
  const inOtherCall = callStatus !== "idle" && callChannel !== conversation.id;
  const callLabel = inThisCall ? "Leave the call" : inOtherCall ? "You are in a call in another channel" : inCall > 0 ? `Join the call (${inCall} in it)` : "Start a call";
  const [pendingAction, setPendingAction] = useState<"archive" | "leave" | null>(null);

  const refreshChannels = () => queryClient.invalidateQueries({ queryKey: ["channels"] });

  const archive = async () => {
    setPendingAction("archive");
    try {
      await channelService.setArchived(conversation.id, true);
      await refreshChannels();
      toast.success("Channel archived", {
        description: `#${conversation.name} is now read-only.`,
      });
    } catch {
      toast.error("Could not archive channel", { description: "You may not have permission." });
    } finally {
      setPendingAction(null);
    }
  };

  const leave = async () => {
    setPendingAction("leave");
    try {
      await channelService.leave(conversation.id);
      const remaining = await queryClient.fetchQuery({
        queryKey: ["channels", conversation.workspaceId],
        queryFn: () => channelService.listChannels(conversation.workspaceId),
      });
      // Move somewhere that still exists, or the view points at a channel the
      // viewer can no longer read.
      const next = remaining.find((channel) => channel.id !== conversation.id);
      if (next) setActiveConversation(next.id);
      toast.success("You left the channel", { description: `#${conversation.name}` });
    } catch {
      toast.error("Could not leave channel");
    } finally {
      setPendingAction(null);
    }
  };

  const isChannel = conversation.kind === "public" || conversation.kind === "private";
  const Glyph = conversation.kind === "private" ? Lock : Hash;
  const members = conversation.memberIds.map((id) => usersById[id]).filter(Boolean).slice(0, 3);

  return (
    <header className="flex h-12 shrink-0 items-center gap-1.5 border-b border-border px-3 sm:px-4">
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <div className="flex min-w-0 items-baseline gap-2">
          <h1 className="flex min-w-0 items-center gap-1 text-md font-semibold tracking-tight text-fg">
            {isChannel && <Glyph className="size-4 shrink-0 text-fg-subtle" aria-hidden />}
            <span className="truncate">{conversation.name}</span>
          </h1>
          {conversation.sharedWith && conversation.sharedWith.length > 0 && (
            <span className="shrink-0 rounded bg-surface-sunken px-1.5 py-0.5 text-xs text-fg-muted" data-testid="shared-badge"
              title={`Shared with ${conversation.sharedWith.join(", ")}`}>
              {conversation.external ? `External · ${conversation.sharedWith[0]}` : `Shared · ${conversation.sharedWith.join(", ")}`}
            </span>
          )}

          <Hint label={isFavorite ? "Remove from favourites" : "Add to favourites"}>
            <button
              type="button"
              aria-label={isFavorite ? "Remove from favourites" : "Add to favourites"}
              aria-pressed={isFavorite}
              onClick={() => {
                const next = !isFavorite;
                setIsFavorite(next);
                void channelService.setFavorite(conversation.id, next);
              }}
              className={cn(
                "grid size-6 shrink-0 place-items-center rounded-md transition-colors hover:bg-surface-hover",
                isFavorite ? "text-warning" : "text-fg-subtle hover:text-fg-muted",
              )}
            >
              <Star className={cn("size-3.5", isFavorite && "fill-current")} />
            </button>
          </Hint>

          <CategoryMenu conversationId={conversation.id} />

          {conversation.purpose && (
            <p className="hidden min-w-0 truncate border-l border-border pl-2 text-xs text-fg-muted lg:block">
              {conversation.purpose}
            </p>
          )}
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-0.5">
        {isChannel && (
          <Hint label="View members">
            <button
              type="button"
              onClick={() => openRightPanel("members")}
              aria-label={formatMembers(conversation.memberCount)}
              className="hidden h-7 items-center gap-1.5 rounded-md border border-border px-1.5 transition-colors hover:border-border-strong hover:bg-surface-hover sm:flex"
            >
              <span className="flex -space-x-1.5">
                {members.map((member) => (
                  <UserAvatar key={member.id} user={member} size="xs" ringClassName="border-surface" />
                ))}
              </span>
              <span className="text-2xs font-semibold tabular-nums text-fg-muted">
                {conversation.memberCount.toLocaleString()}
              </span>
            </button>
          </Hint>
        )}

        <Separator orientation="vertical" className="mx-1 hidden h-5 sm:block" />

        <Hint label={callLabel}>
          <span className="hidden sm:inline-flex">
            <Button variant={inThisCall ? "danger" : "ghost"} size="icon-sm" aria-label={callLabel} disabled={inOtherCall || callStatus === "joining"}
              onClick={() => (inThisCall ? callManager.leave() : void callManager.join(conversation.id, me?.id ?? "", false))}>
              <Phone />
            </Button>
          </span>
        </Hint>
        <Hint label={inThisCall ? "Use the call controls for the camera" : "Start a video call"}>
          <span className="hidden sm:inline-flex">
            <Button variant="ghost" size="icon-sm" aria-label="Start a video call" disabled={inThisCall || inOtherCall || callStatus === "joining"}
              onClick={() => void callManager.join(conversation.id, me?.id ?? "", true)}>
              <Video />
            </Button>
          </span>
        </Hint>
        <Hint label="Task board">
          <Button variant="ghost" size="icon-sm" aria-label="Task board" onClick={() => setBoardOpen(true)}>
            <KanbanSquare />
          </Button>
        </Hint>
        <Hint label="Pinned messages">
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Pinned messages"
            onClick={() => openRightPanel("pinned")}
          >
            <Pin />
          </Button>
        </Hint>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon-sm" aria-label="Conversation options">
              <MoreHorizontal />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-56">
            <DropdownMenuItem onSelect={() => openRightPanel("details")}>
              <Info />
              View conversation details
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => setAddPeopleOpen(true)} disabled={!isChannel}>
              <UserPlus />
              Add people
            </DropdownMenuItem>
            <DropdownMenuItem
              onSelect={() => {
                const next = !isMuted;
                setIsMuted(next);
                toast.success(next ? "Notifications muted" : "Notifications unmuted");
              }}
            >
              {isMuted ? <Bell /> : <BellOff />}
              {isMuted ? "Unmute conversation" : "Mute conversation"}
            </DropdownMenuItem>
            {isChannel && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  disabled={pendingAction !== null}
                  onSelect={(event) => {
                    event.preventDefault();
                    void archive();
                  }}
                >
                  {pendingAction === "archive" ? <Loader2 className="animate-spin" /> : <Archive />}
                  Archive channel
                </DropdownMenuItem>
                <DropdownMenuItem
                  variant="danger"
                  disabled={pendingAction !== null}
                  onSelect={(event) => {
                    event.preventDefault();
                    void leave();
                  }}
                >
                  {pendingAction === "leave" ? <Loader2 className="animate-spin" /> : <LogOut />}
                  Leave channel
                </DropdownMenuItem>
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>

        <Hint label="Conversation details">
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Show conversation details"
            className="xl:hidden"
            onClick={() => setDetailsSheetOpen(true)}
          >
            <Info />
          </Button>
        </Hint>
        <Hint label="Toggle details panel" shortcut="⌘.">
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Toggle details panel"
            className="hidden xl:inline-flex"
            onClick={toggleRightPanel}
          >
            <PanelRight />
          </Button>
        </Hint>
      </div>
      <BoardDialog conversation={conversation} open={isBoardOpen}
        onOpenChange={(next) => { setBoardOpen(next); if (!next) setBoardCardId(null); }} initialCardId={boardCardId} />
    </header>
  );
}
