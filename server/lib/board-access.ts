import { NotFoundError, problem } from "./http";
import { channelsRepo } from "../repo/channels";
import type { BoardResult } from "../repo/boards";

/** A channel's board is for the channel's members; anyone else gets a 404, so its existence is not revealed. */
export async function requireBoardAccess(channelId: string, userId: string): Promise<void> {
  if (!(await channelsRepo.isMember(channelId, userId))) throw new NotFoundError("Channel not found");
}

/** Archived channels keep their board but it cannot be changed. Returns a response to send, or null. */
export async function refuseIfArchived(channelId: string): Promise<Response | null> {
  return (await channelsRepo.isArchived(channelId)) ? problem(409, "archived", "This channel is archived, so its board cannot be changed.") : null;
}

/** The answer for a failed board change. */
export function boardProblem(result: Extract<BoardResult, { ok: false }>): Response {
  switch (result.reason) {
    case "not_found": return problem(404, "not_found", "Not found");
    case "forbidden": return problem(403, "forbidden", "Only the person who wrote it can delete it.");
    case "column_not_empty": return problem(409, "column_not_empty", "Move or delete this column's cards first.");
    case "limit": return problem(409, "limit", "The board is full.");
    case "bad_column": return problem(400, "bad_column", "That column is not on this board.");
    case "bad_assignee": return problem(400, "bad_assignee", "Cards can only be given to people in the channel.");
    case "bad_label": return problem(400, "bad_label", "That label is not on this board.");
  }
}

/** Whether `userId` may be given a card: in the channel. */
export const mayAssign = (channelId: string, userId: string) => channelsRepo.isMember(channelId, userId);
