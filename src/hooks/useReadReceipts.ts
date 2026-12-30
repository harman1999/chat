"use client";

import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { channelService } from "@/services";
import { useMessageStore } from "@/store";
import type { ID } from "@/types";

/**
 * Seeds "seen by" state for the open conversation — who else has read up to
 * what point — so it is right away, not only after someone's next `channel.read`
 * event. Empty where receipts are not shown at all (a large channel).
 */
export function useReadReceipts(conversationId: ID | null | undefined) {
  const setReadReceipts = useMessageStore((state) => state.setReadReceipts);
  const query = useQuery({
    queryKey: ["channel-receipts", conversationId],
    queryFn: () => channelService.readReceipts(conversationId as ID),
    enabled: Boolean(conversationId),
  });

  useEffect(() => {
    if (!conversationId || !query.data) return;
    setReadReceipts(conversationId, query.data);
  }, [conversationId, query.data, setReadReceipts]);
}
