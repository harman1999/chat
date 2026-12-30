import { handler, noContent, parseBody, problem } from "@server/lib/http";
import { requireMessageWrite } from "@server/lib/access";
import { publish } from "@server/lib/events";
import { pollVoteSchema } from "@server/lib/schemas";
import { requireSession } from "@server/lib/session";
import { messagesRepo } from "@server/repo/messages";

function isClosed(poll: { closesAt: string | null; maxVotes: number | null; totalVotes: number }): boolean {
  if (poll.closesAt && new Date(poll.closesAt).getTime() <= Date.now()) return true;
  if (poll.maxVotes !== null && poll.totalVotes >= poll.maxVotes) return true;
  return false;
}

export const POST = handler(async (request: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { user } = await requireSession();
  const { id } = await ctx.params;
  const channelId = await requireMessageWrite(id, user.id);
  const body = await parseBody(request, pollVoteSchema);

  const poll = await messagesRepo.pollState(id);
  if (!poll) return problem(404, "not_a_poll", "That message is not a poll.");
  if (!poll.optionIds.includes(body.optionId)) {
    return problem(422, "unknown_option", "That option does not belong to this poll.");
  }
  if (isClosed(poll)) return problem(422, "poll_closed", "This poll is closed.");

  await messagesRepo.castVote(id, user.id, body.optionId);
  const message = await messagesRepo.get(id, user.id);
  if (message?.poll) await publish("poll.voted", { messageId: id, poll: message.poll }, { channelId });
  return noContent();
});

export const DELETE = handler(async (_request: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { user } = await requireSession();
  const { id } = await ctx.params;
  const channelId = await requireMessageWrite(id, user.id);

  const poll = await messagesRepo.pollState(id);
  if (!poll) return problem(404, "not_a_poll", "That message is not a poll.");
  if (isClosed(poll)) return problem(422, "poll_closed", "This poll is closed.");

  await messagesRepo.retractVote(id, user.id);
  const message = await messagesRepo.get(id, user.id);
  if (message?.poll) await publish("poll.voted", { messageId: id, poll: message.poll }, { channelId });
  return noContent();
});
