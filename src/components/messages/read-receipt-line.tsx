"use client";

import { useUserMap } from "@/hooks";
import { useMessageStore } from "@/store";
import type { ID } from "@/types";

function phrase(names: string[]): string {
  if (names.length === 1) return `Seen by ${names[0]}`;
  if (names.length === 2) return `Seen by ${names[0]} and ${names[1]}`;
  if (names.length <= 4) return `Seen by ${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
  return `Seen by ${names.length} people`;
}

/**
 * "Seen by …" under your own latest message — only where receipts are kept at
 * all (a DM/group DM, or a small channel; `readReceiptsByChannel` is empty
 * everywhere else, so this renders nothing there without needing to know why).
 */
export function ReadReceiptLine({ channelId, createdAt }: { channelId: ID; createdAt: string }) {
  const receipts = useMessageStore((state) => state.readReceiptsByChannel[channelId]);
  const usersById = useUserMap();
  if (!receipts) return null;

  const seenAt = Date.parse(createdAt);
  const names = Object.entries(receipts)
    .filter(([, lastReadAt]) => Date.parse(lastReadAt) >= seenAt)
    .map(([userId]) => usersById[userId]?.displayName)
    .filter(Boolean) as string[];
  if (names.length === 0) return null;

  return <p className="mt-0.5 pl-[3.25rem] text-2xs text-fg-subtle">{phrase(names)}</p>;
}
