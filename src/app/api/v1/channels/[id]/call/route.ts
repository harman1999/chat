import { handler, json } from "@server/lib/http";
import { requireSession } from "@server/lib/session";
import { requireBoardAccess } from "@server/lib/board-access";
import { callsRepo, MAX_PARTICIPANTS } from "@server/lib/calls";

/** Who is in this channel's call right now (to show "Join"), for members of the channel. */
export const GET = handler(async (_request: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { user } = await requireSession();
  const { id } = await ctx.params;
  await requireBoardAccess(id, user.id); // channel members only, as a 404 for anyone else
  return json({ participants: await callsRepo.participants(id), max: MAX_PARTICIPANTS });
});
