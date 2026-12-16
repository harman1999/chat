import { z } from "zod";
import { handler, json, parseBody, problem } from "@server/lib/http";
import { requireSession } from "@server/lib/session";
import { channelsRepo } from "@server/repo/channels";
import { messagesRepo } from "@server/repo/messages";
import { MAX_REMINDERS_PER_PERSON, remindersRepo, reminderTimeProblem } from "@server/repo/reminders";

const schema = z.object({ remindAt: z.string().datetime({ offset: true }) });

/** "Remind me about this message" — at the time given, in their notifications. */
export const POST = handler(async (request: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { user, workspaceId } = await requireSession();
  const { id } = await ctx.params;
  // A message in a conversation they are not in is the same as one that does not exist.
  const channelId = await messagesRepo.liveChannelOf(id);
  if (!channelId || !(await channelsRepo.isMember(channelId, user.id))) return problem(404, "not_found", "That message does not exist.");

  const body = await parseBody(request, schema);
  const remindAt = new Date(body.remindAt);
  const wrong = reminderTimeProblem(remindAt);
  if (wrong) return problem(422, "invalid_time", wrong);

  const created = await remindersRepo.create({ workspaceId, userId: user.id, channelId, messageId: id, remindAt });
  if (!created) return problem(409, "too_many_reminders", `You can have at most ${MAX_REMINDERS_PER_PERSON} reminders. Remove one first.`);
  return json({ id: created, remindAt: remindAt.toISOString() }, { status: 201 });
});
