"use client";

import { Check } from "lucide-react";
import { cn } from "@/lib/utils";
import type { ID, Poll } from "@/types";

function closedReason(poll: Poll): string | null {
  if (poll.closesAt && new Date(poll.closesAt).getTime() <= Date.now()) return "Closed";
  if (poll.maxVotes !== null && poll.totalVotes >= poll.maxVotes) return "Closed — reached its vote limit";
  return null;
}

export function PollCard({
  poll,
  onVote,
  readOnly = false,
  className,
}: {
  poll: Poll;
  onVote?: (optionId: ID) => void;
  /** Counts only — used in previews where voting is not offered. */
  readOnly?: boolean;
  className?: string;
}) {
  const closed = closedReason(poll);
  const canVote = !readOnly && !closed && Boolean(onVote);

  return (
    <div className={cn("mt-1.5 max-w-md space-y-1.5", className)}>
      {poll.options.map((option) => {
        const isMine = poll.myOptionId === option.id;
        const share = poll.totalVotes > 0 ? Math.round((option.votes / poll.totalVotes) * 100) : 0;
        return (
          <button
            key={option.id}
            type="button"
            disabled={!canVote}
            onClick={() => onVote?.(option.id)}
            aria-pressed={isMine}
            className={cn(
              "relative flex w-full items-center gap-2 overflow-hidden rounded-md border px-2.5 py-1.5 text-left text-sm transition-colors",
              isMine ? "border-accent" : "border-border",
              canVote ? "hover:border-border-strong" : "cursor-default",
            )}
          >
            <span
              className={cn("absolute inset-y-0 left-0 bg-surface-active transition-[width]", isMine && "bg-accent/15")}
              style={{ width: `${share}%` }}
              aria-hidden
            />
            <span className="relative flex min-w-0 flex-1 items-center gap-1.5">
              {isMine && <Check className="size-3.5 shrink-0 text-accent" aria-hidden />}
              <span className="truncate">{option.text}</span>
            </span>
            <span className="relative shrink-0 tabular-nums text-fg-subtle">
              {option.votes} {option.votes === 1 ? "vote" : "votes"} · {share}%
            </span>
          </button>
        );
      })}
      <p className="text-2xs text-fg-subtle">
        {poll.totalVotes} {poll.totalVotes === 1 ? "vote" : "votes"} total
        {closed ? ` · ${closed}` : poll.closesAt ? ` · Closes ${new Date(poll.closesAt).toLocaleString()}` : ""}
      </p>
    </div>
  );
}
