import { handler, json, parseBody, problem } from "@server/lib/http";
import { messageBodySchema } from "@server/lib/schemas";
import { ForbiddenError, requireSession } from "@server/lib/session";
import { postMessage } from "@server/lib/post-message";
import { channelsRepo } from "@server/repo/channels";
import { messagesRepo } from "@server/repo/messages";

export const GET = handler(async (request: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { user } = await requireSession();
  const { id } = await ctx.params;
  if (!(await channelsRepo.isMember(id, user.id))) {
    throw new ForbiddenError("You are not a member of this channel");
  }
  const cursor = new URL(request.url).searchParams.get("cursor");
  return json(await messagesRepo.list(id, user.id, cursor));
}, { lane: "open" });

export const POST = handler(async (request: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { user, workspaceId } = await requireSession();
  const { id } = await ctx.params;
  const body = await parseBody(request, messageBodySchema);
  const result = await postMessage({ user, workspaceId, channelId: id, text: body.body, threadRootId: body.threadRootId, attachmentIds: body.attachmentIds, poll: body.poll });
  if (!result.ok) {
    if (result.code === "not_member") throw new ForbiddenError(result.message);
    return problem(result.status, result.code === "channel_archived" ? "channel_archived" : result.code, result.message);
  }
  return json(result.message, { status: 201 });
});
