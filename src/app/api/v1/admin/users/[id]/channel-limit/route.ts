import { z } from "zod";
import { query } from "@server/db/client";
import { audit } from "@server/lib/audit";
import { isGuest } from "@server/lib/guests";
import { publish } from "@server/lib/events";
import { handler, noContent, parseBody, problem } from "@server/lib/http";
import { requirePermission } from "@server/lib/permissions";
import { assertOutranks, OWNER_RANK, rankOfUser } from "@server/lib/rank";
import { requireSession } from "@server/lib/session";
import { channelsRepo } from "@server/repo/channels";

const schema = z.object({
  /** The only channels the guest may be in; `null` removes the limit. An empty list keeps them to direct messages. */
  channelIds: z.array(z.string().min(1).max(200)).max(50).nullable(),
  /** Take them out of the channels they are in that are not on the list (otherwise their presence is reported and nothing changes). */
  removeOthers: z.boolean().default(false),
});

/**
 * Keeps a guest to an exact list of channels. From then on nobody, by any route, can add them to another channel (the database
 * refuses it: migration 0052). Direct messages with people they can see are not affected. Only for guests, never for yourself.
 * Channels the guest is already in that are not listed are not removed unless `removeOthers` says so.
 */
export const PUT = handler(async (request: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { user, workspaceId } = await requireSession();
  await requirePermission(user.id, "p_user_manage_roles");
  const { id } = await ctx.params;
  const { channelIds, removeOthers } = await parseBody(request, schema);

  const [actorRank, targetRank] = await Promise.all([rankOfUser(workspaceId, user.id), rankOfUser(workspaceId, id)]);
  if (!actorRank) return problem(403, "forbidden", "Not permitted");
  if (!targetRank) return problem(404, "not_found", "User not found");
  if (id === user.id) return problem(403, "forbidden", "You cannot change your own channel limit");
  if (targetRank === OWNER_RANK) return problem(403, "forbidden", "An Owner cannot be limited");
  assertOutranks(actorRank, targetRank, "limit the channels of");
  if (!(await isGuest(id))) return problem(422, "not_a_guest", "Only a guest can be kept to certain channels.");

  const target = await query<{ email: string }>(`SELECT email FROM users WHERE id = $1 AND workspace_id = $2`, [id, workspaceId]);
  if (target.length === 0) return problem(404, "not_found", "User not found");

  const wanted = [...new Set(channelIds ?? [])];
  let removeFrom: string[] = [];
  if (channelIds !== null) {
    // Real channels of this workspace; a private one only if you are in it too (you cannot hand out a channel you cannot see).
    const usable = await query<{ id: string }>(
      `SELECT c.id FROM channels c
        WHERE c.workspace_id = $1 AND c.id = ANY($2::text[]) AND (c.kind = 'public' OR (c.kind = 'private' AND EXISTS (SELECT 1 FROM channel_members m WHERE m.channel_id = c.id AND m.user_id = $3)))`,
      [workspaceId, wanted, user.id],
    );
    if (usable.length !== wanted.length) return problem(422, "unknown_channels", "A limit can only name public channels, and private channels that you are in.");

    // Where they are now but are not allowed to stay.
    const outside = await query<{ id: string; name: string; kind: string; visible: boolean }>(
      `SELECT c.id, c.name, c.kind,
              (c.kind = 'public' OR EXISTS (SELECT 1 FROM channel_members m WHERE m.channel_id = c.id AND m.user_id = $3)) AS visible
         FROM channel_members cm JOIN channels c ON c.id = cm.channel_id
        WHERE cm.user_id = $1 AND c.workspace_id = $2 AND c.kind IN ('public','private') AND NOT (c.id = ANY($4::text[]))`,
      [id, workspaceId, user.id, wanted],
    );
    if (outside.length > 0 && !removeOthers) {
      const named = outside.filter((channel) => channel.visible).map((channel) => `#${channel.name}`);
      const hidden = outside.length - named.length;
      return problem(409, "outside_channels", `They are in ${outside.length} channel${outside.length === 1 ? "" : "s"} that ${outside.length === 1 ? "is" : "are"} not on the list: ${[...named, ...(hidden ? [`${hidden} private you are not in`] : [])].join(", ")}. Choose to remove them from those, or add those channels to the list.`);
    }
    removeFrom = outside.map((channel) => channel.id);
  }

  // The limit first, then the removals: nobody can add them somewhere in between.
  await query(`UPDATE users SET channel_limit = $3::text[] WHERE id = $1 AND workspace_id = $2`, [id, workspaceId, channelIds === null ? null : wanted]);
  for (const channelId of removeFrom) await channelsRepo.removeMember(channelId, id);
  // Their open connection keeps a list of its channels for as long as it lives: tell it, or it would go on receiving what is said there.
  if (removeFrom.length > 0) await publish("channel.membership", { channelId: removeFrom[0] }, { userIds: [id] });
  await audit({
    actorId: user.id,
    action: "user.channel_limit_set",
    category: "user",
    severity: "warning",
    target: `${target[0].email}: ${channelIds === null ? "no limit" : `limited to ${wanted.length} channel${wanted.length === 1 ? "" : "s"}`}`,
    request,
  });
  return noContent();
});
