import { handler, json, noContent, parseBody, problem } from "@server/lib/http";
import { maxMessageLength, messageTooLong } from "@server/lib/limits";
import { checkTextForChannel, dlpBlockedMessage, recordFlag } from "@server/lib/dlp";
import { requireMessageAccess, requireMessageWrite } from "@server/lib/access";
import { publish } from "@server/lib/events";
import { messageEditSchema } from "@server/lib/schemas";
import { requireSession } from "@server/lib/session";
import { mayDo } from "@server/lib/permissions";
import { channelsRepo } from "@server/repo/channels";
import { messagesRepo } from "@server/repo/messages";

export const GET = handler(async (_request: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { user } = await requireSession();
  const { id } = await ctx.params;
  await requireMessageAccess(id, user.id);
  const message = await messagesRepo.get(id, user.id);
  if (!message) return problem(404, "not_found", "Message not found");
  return json(message);
});

export const PATCH = handler(async (request: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { user, workspaceId } = await requireSession();
  const { id } = await ctx.params;
  const { body: text } = await parseBody(request, messageEditSchema);
  if (!(await mayDo(user, "p_msg_edit_own"))) return problem(403, "forbidden", "Your role does not allow editing messages");
  const tooLong = messageTooLong(text, await maxMessageLength(workspaceId));
  if (tooLong) return problem(400, "message_too_long", tooLong);
  // Someone removed from a channel can no longer change what they wrote there (the edit is announced to its members).
  await requireMessageWrite(id, user.id);

  const verdict = await checkTextForChannel(workspaceId, await channelsRepo.hostWorkspaceOf(await messagesRepo.channelOf(id) ?? ""), text);
  if (verdict.blocked.length > 0) return problem(422, "dlp_blocked", dlpBlockedMessage(verdict.blocked));

  // Ownership is enforced in the UPDATE itself, so a miss means not yours.
  if (!(await messagesRepo.update(id, user.id, text))) {
    return problem(403, "forbidden", "You can only edit your own messages");
  }

  if (verdict.flagged.length > 0) await recordFlag(user.id, id, verdict.flagged);

  const updated = await messagesRepo.get(id, user.id);
  if (updated) await publish("message.updated", updated, { channelId: updated.channelId });
  return noContent();
});

export const DELETE = handler(async (_request: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { user } = await requireSession();
  const { id } = await ctx.params;
  if (!(await mayDo(user, "p_msg_delete_own"))) return problem(403, "forbidden", "Your role does not allow deleting messages");
  const channelId = await requireMessageWrite(id, user.id);
  if (!(await messagesRepo.remove(id, user.id))) {
    return problem(403, "forbidden", "You can only delete your own messages");
  }
  await publish("message.deleted", { id }, { channelId: channelId ?? undefined });
  return noContent();
});
