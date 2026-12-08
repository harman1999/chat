"use client";

import { create } from "zustand";

export type CallStatus = "idle" | "joining" | "active";

/** One thing a participant is sending: their camera and microphone, or a shared screen. */
export interface CallStream {
  stream: MediaStream;
  kind: "camera" | "screen";
}

interface CallState {
  /** The call this tab is in (or joining), if any. */
  channelId: string | null;
  status: CallStatus;
  /** Who is in each channel's call, as last announced: lets a channel show "Join". */
  rosters: Record<string, string[]>;
  streams: Record<string, CallStream[]>;
  local: MediaStream | null;
  screen: MediaStream | null;
  isMuted: boolean;
  isCameraOn: boolean;
  /** How many connections to other people are open (for the dock, and to see in tests that they are closed). */
  peerCount: number;
  error: string | null;

  patch: (changes: Partial<Omit<CallState, "patch" | "setRoster">>) => void;
  setRoster: (channelId: string, participants: string[]) => void;
}

export const useCallStore = create<CallState>((set) => ({
  channelId: null,
  status: "idle",
  rosters: {},
  streams: {},
  local: null,
  screen: null,
  isMuted: false,
  isCameraOn: false,
  peerCount: 0,
  error: null,
  patch: (changes) => set(changes),
  setRoster: (channelId, participants) => set((state) => ({ rosters: { ...state.rosters, [channelId]: participants } })),
}));
