import { handler, json, noContent, parseBody, problem } from "@server/lib/http";
import { audit } from "@server/lib/audit";
import { publish } from "@server/lib/events";
import { requirePermission } from "@server/lib/permissions";
import { answerShareSchema } from "@server/lib/schemas";
import { requireSession } from "@server/lib/session";
import { sharedChannelsRepo } from "@server/repo/shared-channels";

type Ctx = { params: Promise<{ id: string }> };

/** The partner workspace's administrator accepts or declines an offer. */
export const PATCH = handler(async (request: Request, ctx: Ctx) => {
  const { user, workspaceId } = await requireSession();
  await requirePermission(user.id, "p_admin_settings");
  const { id } = await ctx.params;
  const { accept } = await parseBody(request, answerShareSchema);
  const share = await sharedChannelsRepo.get(id);
  if (!share || share.partnerWorkspaceId !== workspaceId) return problem(404, "not_found", "Offer not found");
  if (!(await sharedChannelsRepo.respond(id, workspaceId, user.id, accept))) {
    return problem(409, "already_answered", "This offer has already been answered or withdrawn");
  }
  await audit({
    actorId: user.id, action: accept ? "channel.share_accepted" : "channel.share_declined", category: "channel",
    severity: "warning", target: `#${share.channelName} ← ${share.hostWorkspaceName}`, request,
  });
  return json(await sharedChannelsRepo.get(id));
});

/** Either side ends a share (or the host withdraws an offer). The partner's people leave the channel at once. */
export const DELETE = handler(async (request: Request, ctx: Ctx) => {
  const { user, workspaceId } = await requireSession();
  await requirePermission(user.id, "p_admin_settings");
  const { id } = await ctx.params;
  const share = await sharedChannelsRepo.get(id);
  if (!share || (share.hostWorkspaceId !== workspaceId && share.partnerWorkspaceId !== workspaceId)) {
    return problem(404, "not_found", "Share not found");
  }
  const ended = await sharedChannelsRepo.end(id, workspaceId, user.id);
  if (!ended) return problem(409, "already_ended", "This share has already ended");
  if (ended.removed.length) await publish("channel.membership", { channelId: ended.channelId }, { userIds: ended.removed });
  await audit({
    actorId: user.id, action: "channel.share_ended", category: "channel", severity: "warning",
    target: `#${share.channelName} (${share.hostWorkspaceName} ↔ ${share.partnerWorkspaceName}, ${ended.removed.length} removed)`, request,
  });
  return noContent();
});
