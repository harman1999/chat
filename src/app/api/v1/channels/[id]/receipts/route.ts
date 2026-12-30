import { handler, json } from "@server/lib/http";
import { ForbiddenError, requireSession } from "@server/lib/session";
import { channelsRepo } from "@server/repo/channels";

/** Who has read up to where, for "seen by" — empty outside a DM/group DM or a small channel, where it would not stay meaningful. */
export const GET = handler(async (_request: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { user } = await requireSession();
  const { id } = await ctx.params;
  if (!(await channelsRepo.isMember(id, user.id))) {
    throw new ForbiddenError("You are not a member of this channel");
  }
  if (!(await channelsRepo.qualifiesForReceipts(id))) return json({ items: [] });
  const items = await channelsRepo.readReceipts(id, user.id);
  return json({ items });
});
