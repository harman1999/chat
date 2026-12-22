"use client";

import {
  CircleUserRound,
  Keyboard,
  LogOut,
  MinusCircle,
  Moon,
  Settings,
  SlidersHorizontal,
  Circle,
} from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { UserAvatar } from "@/components/common";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
  DropdownMenuShortcut,
} from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { useCurrentUser } from "@/hooks";
import { PRESENCE_LABEL } from "@/lib/constants";
import { reloadAs } from "@/lib/navigation";
import { authService, userService } from "@/services";
import { cn } from "@/lib/utils";
import { useUIStore } from "@/store";
import { StatusControl } from "@/components/settings";
import type { PresenceStatus } from "@/types";

const PRESENCE_OPTIONS: { value: PresenceStatus; icon: typeof Circle; tone: string }[] = [
  { value: "online", icon: Circle, tone: "!text-presence-online" },
  { value: "away", icon: Moon, tone: "!text-presence-away" },
  { value: "dnd", icon: MinusCircle, tone: "!text-presence-dnd" },
  { value: "offline", icon: Circle, tone: "!text-presence-offline" },
];

export function UserMenu({ compact = false }: { compact?: boolean }) {
  const router = useRouter();
  const setShortcutsOpen = useUIStore((state) => state.setShortcutsOpen);
  const queryClient = useQueryClient();
  const { data: user } = useCurrentUser();

  // The Availability options used to have no action at all; choosing one did nothing.
  const choosePresence = async (status: PresenceStatus) => {
    try {
      await userService.setPresence(status);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["current-user"] }),
        queryClient.invalidateQueries({ queryKey: ["users"] }),
      ]);
    } catch {
      toast.error("Could not change your availability", { description: "Try again in a moment." });
    }
  };

  if (!user) {
    return (
      <div className={cn("flex items-center", compact ? "size-8 justify-center" : "h-8 gap-2 pl-1 pr-2")}>
        <Skeleton className="size-6 rounded-[5px]" />
        {!compact && <Skeleton className="hidden h-2.5 w-20 rounded-full lg:block" />}
      </div>
    );
  }

  return (
    // Not modal: the status editor in this menu is a popover, and a modal menu blocks every click outside its own
    // content, the popover's included (they use different copies of Radix's layer code, so it is not seen as a layer above).
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger
        aria-label={`Account menu for ${user.displayName}, ${PRESENCE_LABEL[user.presence]}`}
        className={cn(
          "flex items-center rounded-md transition-colors hover:bg-surface-hover data-[state=open]:bg-surface-hover",
          compact ? "size-8 justify-center" : "h-8 gap-2 pl-1 pr-2",
        )}
      >
        <UserAvatar user={user} size="sm" showPresence />
        {!compact && (
          <span className="hidden min-w-0 text-left lg:block">
            <span className="block max-w-32 truncate text-xs font-semibold leading-tight text-fg">
              {user.displayName}
            </span>
            <span className="block text-[0.625rem] leading-tight text-fg-subtle">
              {PRESENCE_LABEL[user.presence]}
            </span>
          </span>
        )}
      </DropdownMenuTrigger>

      <DropdownMenuContent
        align="end"
        className="w-64"
        // The status editor is a popover drawn outside this menu. Without this, a click or focus inside it counts as
        // "outside the menu": the menu closes and takes the editor with it, before anything can be chosen.
        onInteractOutside={(event) => {
          if (event.target instanceof Element && event.target.closest("[data-status-editor]")) event.preventDefault();
        }}
      >
        <div className="flex items-center gap-2.5 px-2 py-2">
          <UserAvatar user={user} size="lg" showPresence ringClassName="border-surface-raised" />
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold text-fg">{user.displayName}</p>
            <p className="truncate text-xs text-fg-muted">{user.title}</p>
          </div>
        </div>

        {/* Status editing happens inline; selecting inside it must not close
            the menu, hence the stopPropagation wrapper. */}
        <div
          className="px-2 pb-2"
          onClick={(event) => event.stopPropagation()}
          onKeyDown={(event) => event.stopPropagation()}
        >
          <StatusControl compact />
        </div>

        <DropdownMenuSeparator />

        <DropdownMenuSub>
          <DropdownMenuSubTrigger>
            <Circle className={cn("!fill-current", `!text-presence-${user.presence}`)} />
            Availability
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent className="w-48">
            {PRESENCE_OPTIONS.map((option) => {
              const Icon = option.icon;
              return (
                <DropdownMenuItem key={option.value} onSelect={() => void choosePresence(option.value)}>
                  <Icon className={cn(option.tone, option.value !== "dnd" && "!fill-current")} />
                  {PRESENCE_LABEL[option.value]}
                </DropdownMenuItem>
              );
            })}
          </DropdownMenuSubContent>
        </DropdownMenuSub>

        <DropdownMenuSeparator />

        <DropdownMenuItem onSelect={() => router.push("/settings/profile")}>
          <CircleUserRound />
          Profile
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => router.push("/settings/preferences")}>
          <SlidersHorizontal />
          Preferences
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => router.push("/settings")}>
          <Settings />
          Settings
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => setShortcutsOpen(true)}>
          <Keyboard />
          Keyboard shortcuts
          <DropdownMenuShortcut>⌘/</DropdownMenuShortcut>
        </DropdownMenuItem>


        <DropdownMenuSeparator />
        <DropdownMenuItem
          variant="danger"
          onSelect={async () => {
            // Ends the session on the server first; only visiting /login did
            // nothing, since it sends anyone still signed in straight back.
            await authService.signOut();
            reloadAs("/login");
          }}
        >
          <LogOut />
          Sign out
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
