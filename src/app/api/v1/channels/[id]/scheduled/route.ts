import { z } from "zod";
import { handler, json, parseBody, problem } from "@server/lib/http";
import { ForbiddenError, requireSession } from "@server/lib/session";
import { channelsRepo } from "@server/repo/channels";
import { messagesRepo } from "@server/repo/messages";
import { MAX_SCHEDULED_PER_PERSON, scheduledRepo } from "@server/repo/scheduled";

const MIN_LEAD_MS = 20_000;
const MAX_LEAD_MS = 366 * 24 * 60 * 60 * 1000;

const schema = z.object({
  body: z.string().trim().min(1).max(12_000),
  sendAt: z.string().datetime({ offset: true }),
  threadRootId: z.string().min(1).max(200).nullish(),
});

/** Writes a message now to be sent into this channel later, as the person who wrote it. */
export const POST = handler(async (request: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { user, workspaceId } = await requireSession();
  const { id } = await ctx.params;
  if (!(await channelsRepo.isMember(id, user.id))) throw new ForbiddenError("You are not a member of this channel");
  if (await channelsRepo.isArchived(id)) return problem(403, "channel_archived", "This channel is archived. Unarchive it to post.");

  const body = await parseBody(request, schema);
  const sendAt = new Date(body.sendAt);
  const lead = sendAt.getTime() - Date.now();
  if (lead < MIN_LEAD_MS) return problem(422, "invalid_time", "Choose a time in the future.");
  if (lead > MAX_LEAD_MS) return problem(422, "invalid_time", "A message can be scheduled up to a year ahead.");
  if (body.threadRootId && (await messagesRepo.channelOf(body.threadRootId)) !== id) {
    return problem(422, "invalid_thread", "That thread is not in this channel");
  }

  const created = await scheduledRepo.create({ workspaceId, channelId: id, authorId: user.id, body: body.body, threadRootId: body.threadRootId ?? null, sendAt });
  if (!created) return problem(409, "too_many_scheduled", `You can have at most ${MAX_SCHEDULED_PER_PERSON} scheduled messages. Cancel one first.`);
  return json({ id: created, sendAt: sendAt.toISOString() }, { status: 201 });
});
