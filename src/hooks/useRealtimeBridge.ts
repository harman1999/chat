"use client";

import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { callManager, realtimeClient } from "@/services";
import { useMessageStore } from "@/store";
import type { ID, Message, Reaction } from "@/types";

interface ReactionPayload {
  messageId: ID;
  emoji: string;
  name: string;
  userId: ID;
}

interface TypingPayload {
  channelId: ID;
  userId: ID;
}

/**
 * Applies inbound socket events to the message store.
 *
 * Mounted once by the app shell. The handlers are the real ones — they run
 * today against `realtimeClient.simulate(...)` and will run unchanged against
 * the server once `NEXT_PUBLIC_WS_URL` is set.
 */
export function useRealtimeBridge() {
  const queryClient = useQueryClient();

  useEffect(() => {
    const store = useMessageStore.getState;

    // A new message changes the unread and mention counts the sidebar shows,
    // and nothing else told it. One refetch per burst, not one per message.
    let countsTimer: ReturnType<typeof setTimeout> | undefined;
    const refreshCounts = () => {
      clearTimeout(countsTimer);
      countsTimer = setTimeout(() => {
        void queryClient.invalidateQueries({ queryKey: ["channels"] });
        void queryClient.invalidateQueries({ queryKey: ["dms"] });
      }, 500);
    };

    // People coming and going: the status next to a name, in the member lists and on the signed-in
    // person's own account button (which read "Offline" until a reload, because the page asks before the
    // live connection has marked them online). Bursts are folded into one refetch.
    let presenceTimer: ReturnType<typeof setTimeout> | undefined;
    const refreshPresence = () => {
      clearTimeout(presenceTimer);
      presenceTimer = setTimeout(() => {
        void queryClient.invalidateQueries({ queryKey: ["current-user"] });
        void queryClient.invalidateQueries({ queryKey: ["users"] });
        void queryClient.invalidateQueries({ queryKey: ["channel-members"] });
      }, 400);
    };

    const unsubscribes = [
      realtimeClient.on("user.online", refreshPresence),
      realtimeClient.on("user.offline", refreshPresence),
      realtimeClient.on<Message>("message.created", ({ payload }) => {
        // The sender is told about their own message too, and that can arrive before the reply to the request
        // that sent it. Both would then be on screen — the grey pending copy and the real one — until the reply
        // lands. Recognise the pending copy (same channel, author, text and thread) and swap it now.
        const pending = Object.values(store().byId).find(
          (candidate) =>
            candidate.id.startsWith("pending_") &&
            candidate.channelId === payload.channelId &&
            candidate.authorId === payload.authorId &&
            candidate.body === payload.body &&
            (candidate.threadRootId ?? null) === (payload.threadRootId ?? null),
        );
        if (pending) store().replaceOptimistic(pending.id, payload);
        else if (payload.threadRootId) store().addReply(payload.threadRootId, payload);
        else store().upsert(payload);
        store().setTyping(payload.channelId, payload.authorId, false);
        refreshCounts();
      }),

      // The server sends this to the person mentioned; nothing listened, so the
      // bell only caught up on a reload.
      realtimeClient.on("notification.created", () => {
        void queryClient.invalidateQueries({ queryKey: ["notifications"] });
      }),

      // Calls: who is in a channel's call, and setup messages from the other people in it.
      realtimeClient.on<{ channelId: ID; participants: ID[] }>("call.state", ({ payload }) => callManager.onState(payload)),
      realtimeClient.on<{ channelId: ID; from: ID; data: Record<string, unknown> }>("call.signal", ({ payload }) => void callManager.onSignal(payload)),
      realtimeClient.on<{ code: string }>("call.error", ({ payload }) => callManager.onError(payload)),

      // Someone changed a board that may be open on this screen.
      realtimeClient.on<{ channelId: ID }>("board.updated", ({ payload }) => {
        void queryClient.invalidateQueries({ queryKey: ["board", payload.channelId] });
      }),

      realtimeClient.on<Message>("message.updated", ({ payload }) => {
        store().patch(payload.id, payload);
      }),

      realtimeClient.on<{ id: ID; threadRootId?: ID | null }>("message.deleted", ({ payload }) => {
        if (payload.threadRootId) store().removeReply(payload.threadRootId, payload.id);
        else store().remove(payload.id);
      }),

      realtimeClient.on<ReactionPayload>("reaction.created", ({ payload }) => {
        const message = store().byId[payload.messageId];
        const already = message?.reactions
          .find((item: Reaction) => item.emoji === payload.emoji)
          ?.userIds.includes(payload.userId);
        // toggleReaction is idempotent only when the current state differs.
        if (!already) {
          store().toggleReaction(payload.messageId, payload.emoji, payload.name, payload.userId);
        }
      }),

      realtimeClient.on<ReactionPayload>("reaction.deleted", ({ payload }) => {
        const message = store().byId[payload.messageId];
        const present = message?.reactions
          .find((item: Reaction) => item.emoji === payload.emoji)
          ?.userIds.includes(payload.userId);
        if (present) {
          store().toggleReaction(payload.messageId, payload.emoji, payload.name, payload.userId);
        }
      }),

      realtimeClient.on<TypingPayload>("typing.started", ({ payload }) => {
        store().setTyping(payload.channelId, payload.userId, true);
      }),

      realtimeClient.on<TypingPayload>("typing.stopped", ({ payload }) => {
        store().setTyping(payload.channelId, payload.userId, false);
      }),

      // Joining, leaving or archiving changes which conversations exist for
      // this viewer, so the sidebar lists have to be refetched.
      realtimeClient.on("channel.membership", () => {
        void queryClient.invalidateQueries({ queryKey: ["channels"] });
        void queryClient.invalidateQueries({ queryKey: ["dms"] });
        void queryClient.invalidateQueries({ queryKey: ["teams"] });
      }),
    ];

    realtimeClient.connect();

    return () => {
      clearTimeout(countsTimer);
      clearTimeout(presenceTimer);
      unsubscribes.forEach((unsubscribe) => unsubscribe());
    };
  }, [queryClient]);
}
