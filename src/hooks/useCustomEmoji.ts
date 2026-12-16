import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { emojiService, type CustomEmoji } from "@/services";

export const CUSTOM_EMOJI_KEY = ["custom-emoji"];

/** The workspace's custom emoji, and a lookup by name. Cached: it changes rarely. */
export function useCustomEmoji(): { list: CustomEmoji[]; byName: Map<string, CustomEmoji> } {
  const { data } = useQuery({ queryKey: CUSTOM_EMOJI_KEY, queryFn: () => emojiService.list(), staleTime: 5 * 60_000, retry: false });
  const list = useMemo(() => data ?? [], [data]);
  const byName = useMemo(() => new Map(list.map((emoji) => [emoji.name, emoji])), [list]);
  return { list, byName };
}
