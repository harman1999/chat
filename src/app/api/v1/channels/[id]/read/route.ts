import { handler, noContent } from "@server/lib/http";
import { requireSession } from "@server/lib/session";
import { publish } from "@server/lib/events";
import { channelsRepo } from "@server/repo/channels";

export const POST = handler(async (_request: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { user } = await requireSession();
  const { id } = await ctx.params;
  const read = await channelsRepo.markRead(id, user.id);
  // Told to the rest of the channel only where "seen by" is shown at all — no point raising an
  // event nobody is listening for in a large channel.
  if (read && (await channelsRepo.qualifiesForReceipts(id))) {
    await publish("channel.read", { channelId: id, userId: user.id, lastReadAt: read.lastReadAt }, { channelId: id });
  }
  return noContent();
});
