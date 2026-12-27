import { z } from "zod";
import { maxMessageLength, messageTooLong } from "@server/lib/limits";
import { handler, json, noContent, parseBody, problem } from "@server/lib/http";
import { requireSession } from "@server/lib/session";
import { MAX_FILES_PER_SCHEDULED, scheduledRepo, sendAtProblem } from "@server/repo/scheduled";

/** Cancels one of your own (or clears one that failed). Someone else's is the same as one that does not exist. */
export const DELETE = handler(async (_request: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { user } = await requireSession();
  const { id } = await ctx.params;
  if (!(await scheduledRepo.cancel(id, user.id))) return problem(404, "not_found", "That scheduled message does not exist.");
  return noContent();
});

const changeSchema = z
  .object({
    body: z.string().trim().max(12_000).optional(),
    sendAt: z.string().datetime({ offset: true }).optional(),
    /** The whole set of files that should go with it (replaces the old set). */
    attachmentIds: z.array(z.string().min(1).max(200)).max(MAX_FILES_PER_SCHEDULED).optional(),
  })
  .refine((value) => value.body !== undefined || value.sendAt !== undefined || value.attachmentIds !== undefined, "Nothing to change");

/**
 * Changes the text and/or the time of one of your own that has not been sent. One that failed can be fixed
 * the same way (it goes back in the queue, with a new time); one being sent this moment cannot be changed.
 * It is checked again, as always, when the time comes.
 */
export const PATCH = handler(async (request: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { user, workspaceId } = await requireSession();
  const { id } = await ctx.params;
  const change = await parseBody(request, changeSchema);
  const tooLong = change.body === undefined ? null : messageTooLong(change.body, await maxMessageLength(workspaceId));
  if (tooLong) return problem(400, "message_too_long", tooLong);
  const sendAt = change.sendAt ? new Date(change.sendAt) : undefined;
  const wrong = sendAt ? sendAtProblem(sendAt) : null;
  if (wrong) return problem(422, "invalid_time", wrong);

  const result = await scheduledRepo.update(id, user.id, { body: change.body, sendAt, attachmentIds: change.attachmentIds });
  if (result === "missing") return problem(404, "not_found", "That scheduled message does not exist.");
  if (result === "busy") return problem(409, "being_sent", "It is being sent right now.");
  if (result === "empty") return problem(422, "invalid_request", "A message needs text or a file.");
  if (result === "files") return problem(422, "invalid_files", "One of the files is not yours to send, or has already been used.");
  if (result === "needs_time") return problem(422, "invalid_time", "This one was not sent. Choose a new time to put it back in the queue.");
  return json({ id, ...(sendAt ? { sendAt: sendAt.toISOString() } : {}) });
});
