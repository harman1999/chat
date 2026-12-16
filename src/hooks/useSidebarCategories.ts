import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { useWorkspaceStore } from "@/store";
import { sidebarService, type SidebarCategory } from "@/services";

/** The person's own sidebar categories, and a way to refresh them after a change. */
export function useSidebarCategories(): { categories: SidebarCategory[]; refresh: () => Promise<void> } {
  const workspaceId = useWorkspaceStore((state) => state.workspaceId);
  const queryClient = useQueryClient();
  const { data } = useQuery({
    queryKey: ["sidebar-categories", workspaceId],
    queryFn: () => sidebarService.categories(),
    enabled: Boolean(workspaceId),
    staleTime: 60_000,
    retry: false,
  });
  const refresh = useCallback(() => queryClient.invalidateQueries({ queryKey: ["sidebar-categories"] }), [queryClient]);
  return { categories: data ?? [], refresh };
}
