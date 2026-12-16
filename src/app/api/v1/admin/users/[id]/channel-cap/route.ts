import { z } from "zod";
import { query } from "@server/db/client";
import { audit } from "@server/lib/audit";
import { isGuest } from "@server/lib/guests";
import { handler, noContent, parseBody, problem } from "@server/lib/http";
import { requirePermission } from "@server/lib/permissions";
import { assertOutranks, OWNER_RANK, rankOfUser } from "@server/lib/rank";
import { requireSession } from "@server/lib/session";

const schema = z.object({
  /** The most channels the guest may be in; `null` removes the cap. 0 keeps them to direct messages. */
  maxChannels: z.number().int().min(0).max(100).nullable(),
});

/**
 * Keeps a guest to at most N channels. From then on nobody, by any route, can add them to another once they are in N (the database
 * refuses it: migration 0053). Direct messages are not counted. Only for guests, never for yourself. A guest who is already in more
 * than N is not taken out of any of them (which ones would it be?): the answer says how many, and you choose.
 */
export const PUT = handler(async (request: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { user, workspaceId } = await requireSession();
  await requirePermission(user.id, "p_user_manage_roles");
  const { id } = await ctx.params;
  const { maxChannels } = await parseBody(request, schema);

  const [actorRank, targetRank] = await Promise.all([rankOfUser(workspaceId, user.id), rankOfUser(workspaceId, id)]);
  if (!actorRank) return problem(403, "forbidden", "Not permitted");
  if (!targetRank) return problem(404, "not_found", "User not found");
  if (id === user.id) return problem(403, "forbidden", "You cannot change your own channel cap");
  if (targetRank === OWNER_RANK) return problem(403, "forbidden", "An Owner cannot be limited");
  assertOutranks(actorRank, targetRank, "limit the channels of");
  if (!(await isGuest(id))) return problem(422, "not_a_guest", "Only a guest can be kept to a number of channels.");

  const target = await query<{ email: string }>(`SELECT email FROM users WHERE id = $1 AND workspace_id = $2`, [id, workspaceId]);
  if (target.length === 0) return problem(404, "not_found", "User not found");

  if (maxChannels !== null) {
    const held = await query<{ n: string }>(
      `SELECT count(*) AS n FROM channel_members cm JOIN channels c ON c.id = cm.channel_id
        WHERE cm.user_id = $1 AND c.workspace_id = $2 AND c.kind NOT IN ('dm', 'group_dm')`,
      [id, workspaceId],
    );
    const inNow = Number(held[0]?.n ?? 0);
    if (inNow > maxChannels) {
      return problem(409, "over_cap", `They are in ${inNow} channel${inNow === 1 ? "" : "s"} already, more than ${maxChannels}. Take them out of ${inNow - maxChannels} first, or choose a higher number.`);
    }
  }

  await query(`UPDATE users SET channel_cap = $3 WHERE id = $1 AND workspace_id = $2`, [id, workspaceId, maxChannels]);
  await audit({
    actorId: user.id,
    action: "user.channel_cap_set",
    category: "user",
    severity: "warning",
    target: `${target[0].email}: ${maxChannels === null ? "no cap" : `at most ${maxChannels} channel${maxChannels === 1 ? "" : "s"}`}`,
    request,
  });
  return noContent();
});
