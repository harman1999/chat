"use client";

import { Check, Folder, FolderPlus } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { CategoryNameDialog } from "@/components/sidebar/category-name-dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Hint } from "@/components/ui/tooltip";
import { useSidebarCategories } from "@/hooks";
import { cn } from "@/lib/utils";
import { sidebarService } from "@/services";
import { isApiError } from "@/services/http";
import type { ID } from "@/types";

/** "File this under…": moves a conversation into one of your own sidebar categories, or back out. */
export function CategoryMenu({ conversationId }: { conversationId: ID }) {
  const { categories, refresh } = useSidebarCategories();
  const [creating, setCreating] = useState(false);
  const current = categories.find((category) => category.channelIds.includes(conversationId));

  const file = async (categoryId: ID | null) => {
    try {
      await sidebarService.file(conversationId, categoryId);
    } catch (error) {
      toast.error("Could not move it", { description: isApiError(error) ? error.message : undefined });
    }
    await refresh();
  };

  return (
    <>
      <DropdownMenu>
        <Hint label={current ? `In ${current.name}` : "Add to a sidebar category"}>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label="Sidebar category"
              className={cn(
                "grid size-6 shrink-0 place-items-center rounded-md transition-colors hover:bg-surface-hover",
                current ? "text-accent" : "text-fg-subtle hover:text-fg-muted",
              )}
            >
              <Folder className={cn("size-3.5", current && "fill-current")} />
            </button>
          </DropdownMenuTrigger>
        </Hint>
        <DropdownMenuContent align="start" className="w-52">
          {categories.map((category) => (
            <DropdownMenuItem key={category.id} onSelect={() => void file(category.id)}>
              {current?.id === category.id ? <Check /> : <span className="size-4" aria-hidden />}
              <span className="truncate">{category.name}</span>
            </DropdownMenuItem>
          ))}
          {current && (
            <DropdownMenuItem onSelect={() => void file(null)}>
              <span className="size-4" aria-hidden />
              Remove from “{current.name}”
            </DropdownMenuItem>
          )}
          {categories.length > 0 && <DropdownMenuSeparator />}
          <DropdownMenuItem onSelect={() => setCreating(true)}>
            <FolderPlus />
            New category…
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <CategoryNameDialog
        open={creating}
        onOpenChange={setCreating}
        title="New category"
        confirmLabel="Create and add"
        onSubmit={async (name) => {
          const made = await sidebarService.create(name);
          await sidebarService.file(conversationId, made.id);
          await refresh();
        }}
      />
    </>
  );
}
