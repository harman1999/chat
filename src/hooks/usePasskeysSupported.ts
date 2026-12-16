"use client";

import { useSyncExternalStore } from "react";
import { passkeysSupported } from "@/lib/passkeys";

const noSubscription = () => () => {};

/**
 * Whether this browser can do passkeys. False on the server and during hydration, then
 * the real answer, so what the server drew and the first client render agree.
 */
export function usePasskeysSupported(): boolean {
  return useSyncExternalStore(noSubscription, passkeysSupported, () => false);
}
