import { handler, noContent, problem } from "@server/lib/http";
import { audit } from "@server/lib/audit";
import { publish } from "@server/lib/events";
import { requirePermission } from "@server/lib/permissions";
import { rankOfUser } from "@server/lib/rank";
import { ForbiddenError, requireSession } from "@server/lib/session";
import { channelsRepo } from "@server/repo/channels";
import { usersRepo } from "@server/repo/users";

type Ctx = { params: Promise<{ id: string; userId: string }> };

/** `me` removes the caller — leaving a channel. Anyone else needs permission. */
export const DELETE = handler(async (request: Request, ctx: Ctx) => {
  const { user, workspaceId } = await requireSession();
  const { id, userId } = await ctx.params;
  const target = userId === "me" ? user.id : userId;

  if (!(await channelsRepo.isMember(id, user.id))) {
    throw new ForbiddenError("You are not a member of this channel");
  }
  if (target !== user.id) {
    await requirePermission(user.id, "p_ch_manage_members");
  }

  const channel = await channelsRepo.get(id, user.id, workspaceId);
  if (target !== user.id) {
    // A direct message belongs to the people in it: nobody removes the other person from it (they can leave it).
    if (channel?.kind === "dm" || channel?.kind === "group_dm") return problem(403, "forbidden", "You cannot remove people from a direct message");
    // Nor someone who outranks you: any member may manage who is in a channel, but not push out an administrator or the owner.
    const [actorRank, targetRank] = await Promise.all([rankOfUser(workspaceId, user.id), rankOfUser(workspaceId, target)]);
    if (actorRank && targetRank && targetRank > actorRank) return problem(403, "forbidden", "You cannot remove someone who outranks you");
  }
  // Across a share each side manages its own people: nobody removes someone from the other workspace, from either
  // side (the host's view of a shared channel has `sharedWith`, the partner's has `external`).
  const shared = channel?.external === true || (channel?.sharedWith?.length ?? 0) > 0;
  if (target !== user.id && shared && !(await usersRepo.get(target, workspaceId))) {
    return problem(404, "not_found", "That person is not in this channel");
  }
  if (!(await channelsRepo.removeMember(id, target))) {
    return problem(404, "not_found", "That person is not in this channel");
  }

  await publish("channel.membership", { channelId: id }, { userIds: [target] });
  await audit({
    actorId: user.id,
    action: target === user.id ? "channel.left" : "channel.member_removed",
    category: "channel",
    target: `#${channel?.name ?? id}${target === user.id ? "" : ` -${target}`}`,
    request,
  });

  return noContent();
});
