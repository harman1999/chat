"use client";

import { useCallback } from "react";
import { useUIStore, useWorkspaceStore } from "@/store";
import type { ID } from "@/types";

/**
 * Navigation used by "My tasks": switch to the card's channel, then let
 * `ChannelHeader` open that channel's board with the card already expanded.
 * Mirrors `useJumpToMessage`'s switch-then-let-the-view-pick-it-up shape.
 */
export function useOpenBoardCard() {
  const setActiveConversation = useWorkspaceStore((state) => state.setActiveConversation);
  const setNavSection = useWorkspaceStore((state) => state.setNavSection);
  const setPendingBoardCard = useUIStore((state) => state.setPendingBoardCard);

  return useCallback(
    (channelId: ID, cardId: ID) => {
      setNavSection("home");
      setActiveConversation(channelId);
      setPendingBoardCard({ channelId, cardId });
    },
    [setActiveConversation, setNavSection, setPendingBoardCard],
  );
}
