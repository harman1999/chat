import { handler, json, parseBody, problem } from "@server/lib/http";
import { audit } from "@server/lib/audit";
import { requirePermission } from "@server/lib/permissions";
import { SHARE_OFFER_RULE } from "@server/lib/rate-limit";
import { shareChannelSchema } from "@server/lib/schemas";
import { requireSession } from "@server/lib/session";
import { sharedChannelsRepo } from "@server/repo/shared-channels";

/** The shares this workspace is part of: offers it has made, offers made to it, and the live ones. */
export const GET = handler(async () => {
  const { user, workspaceId } = await requireSession();
  await requirePermission(user.id, "p_admin_settings");
  const shares = await sharedChannelsRepo.listFor(workspaceId);
  return json(shares.map((share) => ({ ...share, direction: share.hostWorkspaceId === workspaceId ? "outgoing" : "incoming" })));
});

/** Offers one of this workspace's channels to another workspace. It opens only if that workspace's administrator accepts. */
export const POST = handler(async (request: Request) => {
  const { user, workspaceId } = await requireSession();
  await requirePermission(user.id, "p_admin_settings");
  const body = await parseBody(request, shareChannelSchema);
  const result = await sharedChannelsRepo.invite({
    channelId: body.channelId, hostWorkspaceId: workspaceId, partnerSlug: body.workspace, invitedBy: user.id,
  });
  if (!result.ok) {
    const answers = {
      no_channel: [404, "not_found", "Channel not found"],
      not_shareable: [409, "not_shareable", "Only a public or private channel can be shared"],
      no_workspace: [404, "no_workspace", "There is no workspace with that address"],
      same_workspace: [422, "same_workspace", "That is this workspace"],
      exists: [409, "already_shared", "This channel is already shared with, or offered to, that workspace"],
    } as const;
    const [status, code, message] = answers[result.reason];
    return problem(status, code, message);
  }
  await audit({
    actorId: user.id, action: "channel.share_offered", category: "channel", severity: "warning",
    target: `#${result.share.channelName} → ${result.share.partnerWorkspaceName}`, request,
  });
  return json(result.share, { status: 201 });
}, { rateLimit: SHARE_OFFER_RULE });
