import { z } from "zod";
import { maxMessageLength, messageTooLong } from "@server/lib/limits";
import { handler, json, parseBody, problem } from "@server/lib/http";
import { ForbiddenError, requireSession } from "@server/lib/session";
import { channelsRepo } from "@server/repo/channels";
import { messagesRepo } from "@server/repo/messages";
import { MAX_FILES_PER_SCHEDULED, MAX_SCHEDULED_PER_PERSON, scheduledRepo, sendAtProblem } from "@server/repo/scheduled";

const schema = z
  .object({
    body: z.string().trim().max(12_000).default(""),
    sendAt: z.string().datetime({ offset: true }),
    threadRootId: z.string().min(1).max(200).nullish(),
    /** Files already uploaded by this person and not yet on a message. */
    attachmentIds: z.array(z.string().min(1).max(200)).max(MAX_FILES_PER_SCHEDULED).optional(),
  })
  .refine((value) => value.body.length > 0 || (value.attachmentIds?.length ?? 0) > 0, { message: "A message needs text or a file", path: ["body"] });

/** Writes a message now to be sent into this channel later, as the person who wrote it. */
export const POST = handler(async (request: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { user, workspaceId } = await requireSession();
  const { id } = await ctx.params;
  if (!(await channelsRepo.isMember(id, user.id))) throw new ForbiddenError("You are not a member of this channel");
  if (await channelsRepo.isArchived(id)) return problem(403, "channel_archived", "This channel is archived. Unarchive it to post.");

  const body = await parseBody(request, schema);
  const tooLong = messageTooLong(body.body, await maxMessageLength(workspaceId));
  if (tooLong) return problem(400, "message_too_long", tooLong);
  const sendAt = new Date(body.sendAt);
  const wrong = sendAtProblem(sendAt);
  if (wrong) return problem(422, "invalid_time", wrong);
  if (body.threadRootId && (await messagesRepo.channelOf(body.threadRootId)) !== id) {
    return problem(422, "invalid_thread", "That thread is not in this channel");
  }

  const created = await scheduledRepo.create({ workspaceId, channelId: id, authorId: user.id, body: body.body, threadRootId: body.threadRootId ?? null, sendAt, attachmentIds: body.attachmentIds });
  if (created === "files") return problem(422, "invalid_files", "One of the files is not yours to send, or has already been used.");
  if (created === null) return problem(409, "too_many_scheduled", `You can have at most ${MAX_SCHEDULED_PER_PERSON} scheduled messages. Cancel one first.`);
  return json({ id: created, sendAt: sendAt.toISOString() }, { status: 201 });
});
