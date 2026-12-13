"use client";

import * as React from "react";
import { CallDock } from "@/components/chat/call-dock";
import { ChannelDialogs } from "@/components/chat/channel-dialogs";
import { JumpDialog, SearchDialog } from "@/components/search";
import { WorkspaceBootstrap } from "@/components/workspace/workspace-bootstrap";
import { TeamRail, WorkspaceSidebar } from "@/components/sidebar";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { useTheme } from "next-themes";
import { useConversationMap, useHotkeys, useMediaQuery, usePreferences, useRealtimeBridge, useTeamRail } from "@/hooks";
import { nextUnreadConversation } from "@/lib/conversation-order";
import { enableNativePush, nativePush } from "@/lib/native-push";
import { cn } from "@/lib/utils";
import { pushService } from "@/services/pushService";
import { useUIStore, useWorkspaceStore } from "@/store";
import { RightPanel } from "./right-panel";
import { MobileTabBar } from "./mobile-tab-bar";
import { ShortcutsDialog } from "./shortcuts-dialog";
import { TopBar } from "./top-bar";

/**
 * Three-column application shell.
 *
 * - ≥1024px  sidebar is inline and collapsible to a 64px rail
 * - <1024px  sidebar moves into a left drawer
 * - ≥1280px  details panel is inline
 * - <1280px  details panel becomes a right slide-over
 *
 * Only this component knows about breakpoints; every panel below it is
 * viewport-agnostic and simply renders into the slot it is given.
 */
export function AppShell({ children }: { children: React.ReactNode }) {
  const isSidebarCollapsed = useUIStore((state) => state.isSidebarCollapsed);
  const isDrawerOpen = useUIStore((state) => state.isSidebarDrawerOpen);
  const setDrawerOpen = useUIStore((state) => state.setSidebarDrawerOpen);
  const isRightPanelOpen = useUIStore((state) => state.isRightPanelOpen);
  const setRightPanelOpen = useUIStore((state) => state.setRightPanelOpen);
  const isDetailsSheetOpen = useUIStore((state) => state.isDetailsSheetOpen);
  const setDetailsSheetOpen = useUIStore((state) => state.setDetailsSheetOpen);
  const toggleSidebar = useUIStore((state) => state.toggleSidebar);
  const toggleRightPanel = useUIStore((state) => state.toggleRightPanel);
  const setSearchOpen = useUIStore((state) => state.setSearchOpen);
  const setJumpOpen = useUIStore((state) => state.setJumpOpen);
  const setActiveConversation = useWorkspaceStore((state) => state.setActiveConversation);
  const conversations = useConversationMap();
  const setShortcutsOpen = useUIStore((state) => state.setShortcutsOpen);
  const rightPanelView = useUIStore((state) => state.rightPanelView);
  // Below xl the right-hand surface is a slide-over. Mounting it only there
  // keeps its overlay from covering the desktop layout.
  const isWideDesktop = useMediaQuery("(min-width: 1280px)");
  const activeNavSection = useWorkspaceStore((state) => state.activeNavSection);
  const activeThreadRootId = useUIStore((state) => state.activeThreadRootId);

  // Outside a conversation, only a thread is worth the right-hand column.
  const isThreadOpen = rightPanelView === "thread" && Boolean(activeThreadRootId);
  const showRightPanel = isRightPanelOpen && (activeNavSection === "home" || isThreadOpen);

  useRealtimeBridge();
  // In the native phone app: ask for notification permission once signed in, and give the server this phone's token.
  React.useEffect(() => {
    const native = nativePush();
    if (!native) return;
    void enableNativePush(native.plugin, native.platform, (device) => pushService.addNative(device), (url) => window.location.assign(url)).catch(() => undefined);
  }, []);
  const teamRail = useTeamRail();
  const { resolvedTheme, setTheme: setBrowserTheme } = useTheme();
  const { setTheme: savePreference } = usePreferences();

  useHotkeys(
    React.useMemo(
      () => [
        { key: "k", mod: true, allowInInput: true, handler: () => setSearchOpen(true) },
        { key: "j", mod: true, allowInInput: true, handler: () => setJumpOpen(true) },
        {
          // The first conversation with something unread (mentions first), other than the one open.
          key: "ArrowDown",
          alt: true,
          shift: true,
          allowInInput: true,
          handler: () => {
            const next = nextUnreadConversation(Object.values(conversations), useWorkspaceStore.getState().activeConversationId);
            if (next) setActiveConversation(next.id);
          },
        },
        { key: "b", mod: true, handler: toggleSidebar },
        {
          key: ".",
          mod: true,
          // Below xl the details surface is a slide-over, not an inline column.
          handler: () =>
            window.matchMedia("(min-width: 1280px)").matches
              ? toggleRightPanel()
              : setDetailsSheetOpen(!useUIStore.getState().isDetailsSheetOpen),
        },
        { key: "/", mod: true, handler: () => setShortcutsOpen(true) },
        {
          // Light <-> dark, from whatever is showing now (so "system" becomes the other one). Saved like the menu does.
          key: "l",
          mod: true,
          shift: true,
          allowInInput: true,
          handler: () => {
            const next = resolvedTheme === "dark" ? "light" : "dark";
            setBrowserTheme(next);
            savePreference(next);
          },
        },
      ],
      [conversations, resolvedTheme, savePreference, setActiveConversation, setBrowserTheme, setDetailsSheetOpen, setJumpOpen, setSearchOpen, setShortcutsOpen, toggleRightPanel, toggleSidebar],
    ),
  );

  return (
    <div className="flex h-[100dvh] w-full flex-col overflow-hidden bg-canvas text-fg">
      <WorkspaceBootstrap />
      <TopBar />

      <div className="flex min-h-0 flex-1">
        {/* Team tiles beside the channel list — desktop, when there are teams. Below
            lg the drawer has a picker instead, which has room for a name. */}
        {teamRail.isVisible && (
          <div className="hidden shrink-0 lg:block">
            <TeamRail sections={teamRail.sections} onSelect={teamRail.select} />
          </div>
        )}

        {/* Inline sidebar — desktop and large tablets */}
        <aside
          aria-label="Workspace"
          className={cn(
            "hidden shrink-0 lg:block",
            isSidebarCollapsed ? "w-16" : "w-[var(--spacing-sidebar)]",
          )}
        >
          <WorkspaceSidebar isCollapsed={isSidebarCollapsed} />
        </aside>

        {/* Centre column */}
        <main className="flex min-h-0 min-w-0 flex-1 flex-col border-border lg:border-l">
          {children}
        </main>

        {/* Inline details panel — wide desktop only */}
        {showRightPanel && (
          <aside
            aria-label="Conversation details"
            className="hidden w-[var(--spacing-rightpanel)] shrink-0 border-l border-border xl:block"
          >
            <RightPanel onClose={() => setRightPanelOpen(false)} />
          </aside>
        )}
      </div>

      <MobileTabBar />

      {/* Sidebar drawer — below lg */}
      <Sheet open={isDrawerOpen} onOpenChange={setDrawerOpen}>
        <SheetContent side="left" showClose={false} className="border-sidebar-border bg-sidebar p-0">
          <SheetTitle className="sr-only">Workspace navigation</SheetTitle>
          <SheetDescription className="sr-only">
            Channels, direct messages and workspace navigation.
          </SheetDescription>
          <WorkspaceSidebar onClose={() => setDrawerOpen(false)} />
        </SheetContent>
      </Sheet>

      {/* Details / thread slide-over — below xl only */}
      {!isWideDesktop && (
        <Sheet open={isDetailsSheetOpen} onOpenChange={setDetailsSheetOpen}>
          <SheetContent side="right" showClose={false} className="p-0">
            <SheetTitle className="sr-only">Conversation details</SheetTitle>
            <SheetDescription className="sr-only">
              About, pinned messages, members, files and threads for the current conversation.
            </SheetDescription>
            <RightPanel onClose={() => setDetailsSheetOpen(false)} />
          </SheetContent>
        </Sheet>
      )}

      <SearchDialog />
      <JumpDialog />
      <ShortcutsDialog />
      <ChannelDialogs />
      <CallDock />
    </div>
  );
}
