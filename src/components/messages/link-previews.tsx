"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { X } from "lucide-react";
import { messageService } from "@/services";
import type { ID } from "@/types";

const HAS_LINK = /https?:\/\//i;

/** The address's host, for the line under the title. */
function hostOf(url: string): string {
  try {
    return new URL(url).host.replace(/^www\./, "");
  } catch {
    return "";
  }
}

/**
 * What the pages a message links to say about themselves: a site name, a title and a line. The server
 * fetches them (the viewer's browser never contacts those sites), and everything shown is plain text. The
 * link goes to the address written in the message, so a page cannot present a different destination.
 */
export function LinkPreviews({ messageId, body, canRemove = false }: { messageId: ID; body: string; canRemove?: boolean }) {
  const queryClient = useQueryClient();
  // Not for a message still being sent, and not for one with no link in it.
  const isReal = !messageId.startsWith("pending_") && HAS_LINK.test(body);
  const { data } = useQuery({
    queryKey: ["link-previews", messageId, body],
    queryFn: () => messageService.linkPreviews(messageId),
    enabled: isReal,
    staleTime: 60 * 60_000,
    retry: false,
  });
  if (!data || data.length === 0) return null;

  const remove = async () => {
    // Gone at once for the author; the server keeps it gone for everyone else, who see it on their next load.
    queryClient.setQueryData(["link-previews", messageId, body], []);
    try {
      await messageService.setLinkPreviewsHidden(messageId, true);
    } catch {
      void queryClient.invalidateQueries({ queryKey: ["link-previews", messageId] });
    }
  };

  return (
    <div className="group/previews relative mt-1.5 space-y-1.5">
      {canRemove && (
        <button
          type="button"
          onClick={() => void remove()}
          aria-label="Remove link previews from this message"
          title="Remove link previews from this message"
          className="absolute right-1 top-1 z-10 hidden size-5 items-center justify-center rounded bg-surface text-fg-subtle shadow-xs hover:text-fg group-hover/previews:flex focus-visible:flex"
        >
          <X className="size-3" />
        </button>
      )}
      {data.map((preview) => (
        <a
          key={preview.url}
          href={preview.url}
          target="_blank"
          rel="noopener noreferrer nofollow"
          className="block max-w-md rounded-md border border-border border-l-[3px] border-l-accent/50 bg-surface-subtle px-3 py-2 transition-colors hover:bg-surface-hover"
        >
          {preview.image && (
            // Served by this app, not the linked site; a picture that fails to load just disappears.
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={preview.image}
              alt=""
              loading="lazy"
              referrerPolicy="no-referrer"
              className="mb-1.5 h-32 w-full rounded object-cover"
              onError={(event) => {
                event.currentTarget.style.display = "none";
              }}
            />
          )}
          <span className="block truncate text-2xs text-fg-subtle">{preview.siteName || hostOf(preview.url)}</span>
          <span className="block truncate text-sm font-semibold text-accent">{preview.title}</span>
          {preview.description && <span className="mt-0.5 line-clamp-2 block text-xs leading-relaxed text-fg-muted">{preview.description}</span>}
        </a>
      ))}
    </div>
  );
}
