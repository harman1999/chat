import { handler, noContent, parseBody, problem } from "@server/lib/http";
import { requireMessageAccess } from "@server/lib/access";
import { publish } from "@server/lib/events";
import { reactionSchema } from "@server/lib/schemas";
import { requireSession } from "@server/lib/session";
import { emojiRepo } from "@server/repo/emoji";
import { runReactionWorkflows } from "@server/lib/workflow-engine";
import { messagesRepo } from "@server/repo/messages";

export const POST = handler(async (request: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { user, workspaceId } = await requireSession();
  const { id } = await ctx.params;
  await requireMessageAccess(id, user.id);
  const body = await parseBody(request, reactionSchema);
  // `:name:` is a custom emoji, and must be one this workspace has; anything else is a plain emoji.
  const custom = /^:([a-z0-9_]{2,32}):$/.exec(body.emoji)?.[1];
  if (body.emoji.includes(":") ? !custom || !(await emojiRepo.exists(workspaceId, custom)) : body.emoji.length > 16) {
    return problem(422, "unknown_emoji", "That emoji does not exist.");
  }
  if (custom) body.name = custom;
  await messagesRepo.addReaction(id, user.id, body.emoji, body.name ?? body.emoji);
  const channelId = await messagesRepo.channelOf(id);
  await publish(
    "reaction.created",
    { messageId: id, emoji: body.emoji, name: body.name ?? body.emoji, userId: user.id },
    { channelId: channelId ?? undefined },
  );
  if (channelId) void runReactionWorkflows({ workspaceId, channelId, messageId: id, emoji: body.emoji, userName: user.displayName, userId: user.id });
  return noContent();
});
