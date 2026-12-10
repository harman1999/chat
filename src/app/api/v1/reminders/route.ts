import { z } from "zod";
import { handler, json, parseBody, problem } from "@server/lib/http";
import { requireSession } from "@server/lib/session";
import { channelsRepo } from "@server/repo/channels";
import { MAX_REMINDERS_PER_PERSON, remindersRepo, reminderTimeProblem } from "@server/repo/reminders";

/** The signed-in person's own reminders, soonest first. */
export const GET = handler(async () => {
  const { user } = await requireSession();
  return json({ items: await remindersRepo.forUser(user.id) });
});

const noteSchema = z.object({
  remindAt: z.string().datetime({ offset: true }),
  // Control characters are refused: this text is shown in a notification and sent to phones.
  note: z.string().trim().min(1).max(500).regex(/^[^\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]+$/, "Remove the control characters"),
  /** Where it was typed, so the notice can take them back. Optional, and only kept if they are in it. */
  channelId: z.string().min(1).max(200).optional(),
});

/** A reminder that is not about a message: `/remind tomorrow at 9 send the report`. The time is worked out in the browser. */
export const POST = handler(async (request: Request) => {
  const { user, workspaceId } = await requireSession();
  const body = await parseBody(request, noteSchema);
  const remindAt = new Date(body.remindAt);
  const wrong = reminderTimeProblem(remindAt);
  if (wrong) return problem(422, "invalid_time", wrong);

  // Remembered only for a conversation they are in; anything else is simply not kept (never an error that reveals it exists).
  const channelId = body.channelId && (await channelsRepo.isMember(body.channelId, user.id)) ? body.channelId : null;
  const created = await remindersRepo.create({ workspaceId, userId: user.id, channelId, note: body.note, remindAt });
  if (!created) return problem(409, "too_many_reminders", `You can have at most ${MAX_REMINDERS_PER_PERSON} reminders. Remove one first.`);
  return json({ id: created, remindAt: remindAt.toISOString() }, { status: 201 });
});
