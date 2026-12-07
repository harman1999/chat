import { z } from "zod";
import { handler, json, parseBody, problem } from "@server/lib/http";
import { requireSession } from "@server/lib/session";
import { channelsRepo } from "@server/repo/channels";
import { messagesRepo } from "@server/repo/messages";
import { MAX_REMINDERS_PER_PERSON, remindersRepo } from "@server/repo/reminders";

const MIN_LEAD_MS = 20_000;
const MAX_LEAD_MS = 366 * 24 * 60 * 60 * 1000;
const schema = z.object({ remindAt: z.string().datetime({ offset: true }) });

/** "Remind me about this message" — at the time given, in their notifications. */
export const POST = handler(async (request: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { user, workspaceId } = await requireSession();
  const { id } = await ctx.params;
  // A message in a conversation they are not in is the same as one that does not exist.
  const channelId = await messagesRepo.channelOf(id);
  if (!channelId || !(await channelsRepo.isMember(channelId, user.id))) return problem(404, "not_found", "That message does not exist.");

  const body = await parseBody(request, schema);
  const remindAt = new Date(body.remindAt);
  const lead = remindAt.getTime() - Date.now();
  if (lead < MIN_LEAD_MS) return problem(422, "invalid_time", "Choose a time in the future.");
  if (lead > MAX_LEAD_MS) return problem(422, "invalid_time", "A reminder can be set up to a year ahead.");

  const created = await remindersRepo.create({ workspaceId, userId: user.id, channelId, messageId: id, remindAt });
  if (!created) return problem(409, "too_many_reminders", `You can have at most ${MAX_REMINDERS_PER_PERSON} reminders. Remove one first.`);
  return json({ id: created, remindAt: remindAt.toISOString() }, { status: 201 });
});
