"use client";

import { ArrowDown, ArrowUp, MoreHorizontal, Pencil, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Hint } from "@/components/ui/tooltip";
import { useSidebarCategories } from "@/hooks";
import { sidebarService, type SidebarCategory } from "@/services";
import { isApiError } from "@/services/http";
import { useWorkspaceStore } from "@/store";
import type { Channel } from "@/types";
import { CategoryNameDialog } from "./category-name-dialog";
import { ChannelItem } from "./channel-item";
import { DirectMessageItem } from "./dm-item";
import { SidebarGroup } from "./sidebar-group";

/** One of the person's own categories: its conversations, and a menu to rename, move or delete it. */
export function CategoryGroup({
  category,
  conversations,
  index,
  total,
  isCollapsed,
}: {
  category: SidebarCategory;
  /** The channels and direct messages filed in it. */
  conversations: Channel[];
  index: number;
  total: number;
  isCollapsed?: boolean;
}) {
  const { refresh } = useSidebarCategories();
  const key = `cat-${category.id}`;
  const isOpen = useWorkspaceStore((state) => !state.collapsedGroups[key]);
  const toggleGroup = useWorkspaceStore((state) => state.toggleGroup);
  const [renaming, setRenaming] = useState(false);

  const act = async (work: () => Promise<void>, failure: string) => {
    try {
      await work();
    } catch (error) {
      toast.error(failure, { description: isApiError(error) ? error.message : undefined });
    }
    await refresh();
  };

  return (
    <>
      <SidebarGroup
        id={key}
        title={category.name}
        isCollapsed={isCollapsed}
        isOpen={isOpen}
        onToggle={() => toggleGroup(key)}
        actions={
          <DropdownMenu>
            <Hint label="Category options" side="top">
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  aria-label={`Options for ${category.name}`}
                  className="grid size-5 shrink-0 place-items-center rounded text-sidebar-subtle opacity-0 transition-[opacity,background-color,color] hover:bg-sidebar-hover hover:text-sidebar-fg focus-sidebar focus-visible:opacity-100 group-hover/group:opacity-100 data-[state=open]:opacity-100 [@media(hover:none)]:opacity-100"
                >
                  <MoreHorizontal className="size-3.5" />
                </button>
              </DropdownMenuTrigger>
            </Hint>
            <DropdownMenuContent align="start" className="w-44">
              <DropdownMenuItem onSelect={() => setRenaming(true)}>
                <Pencil />
                Rename
              </DropdownMenuItem>
              <DropdownMenuItem disabled={index === 0} onSelect={() => void act(() => sidebarService.update(category.id, { position: index - 1 }), "Could not move it")}>
                <ArrowUp />
                Move up
              </DropdownMenuItem>
              <DropdownMenuItem disabled={index >= total - 1} onSelect={() => void act(() => sidebarService.update(category.id, { position: index + 1 }), "Could not move it")}>
                <ArrowDown />
                Move down
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="danger" onSelect={() => void act(() => sidebarService.remove(category.id), "Could not delete it")}>
                <Trash2 />
                Delete category
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        }
      >
        {conversations.map((conversation) =>
          conversation.kind === "dm" || conversation.kind === "group_dm" ? (
            <DirectMessageItem key={conversation.id} conversation={conversation} isCollapsed={isCollapsed} />
          ) : (
            <ChannelItem key={conversation.id} channel={conversation} isCollapsed={isCollapsed} />
          ),
        )}
        {conversations.length === 0 && !isCollapsed && (
          <p className="px-2 py-1.5 text-xs text-sidebar-subtle">Empty. Use the folder button in a conversation’s header to file it here.</p>
        )}
      </SidebarGroup>
      <CategoryNameDialog
        open={renaming}
        onOpenChange={setRenaming}
        title="Rename category"
        initial={category.name}
        confirmLabel="Rename"
        onSubmit={async (name) => {
          await sidebarService.update(category.id, { name });
          await refresh();
        }}
      />
      <div className="h-3" />
    </>
  );
}
