"use client";

import { useQuery } from "@tanstack/react-query";
import { boardService } from "@/services";
import { useCurrentUserId } from "./useDirectory";

/** Board cards, across every channel you're in, where you're the assignee or the one who added it. */
export function useMyCards() {
  return useQuery({
    queryKey: ["my-cards"],
    queryFn: () => boardService.mine(),
    staleTime: 30_000,
  });
}

/** Cards assigned to you, for the Boards sidebar badge — not those you merely added for someone else. */
export function useMyCardCount(): number {
  const { data } = useMyCards();
  const me = useCurrentUserId();
  return data?.filter((card) => card.assignees.some((assignee) => assignee.id === me)).length ?? 0;
}
