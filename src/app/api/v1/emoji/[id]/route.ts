import { audit } from "@server/lib/audit";
import { handler, noContent, problem } from "@server/lib/http";
import { hasPermission } from "@server/lib/permissions";
import { requireSession } from "@server/lib/session";
import { emojiRepo } from "@server/repo/emoji";

/** Removes an emoji — by whoever added it, or an administrator who manages the workspace. */
export const DELETE = handler(async (request: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { user, workspaceId } = await requireSession();
  const { id } = await ctx.params;
  const emoji = await emojiRepo.get(id, workspaceId);
  if (!emoji) return problem(404, "not_found", "That emoji does not exist.");
  if (emoji.created_by !== user.id && !(await hasPermission(user.id, "p_admin_settings"))) {
    return problem(403, "forbidden", "Only the person who added it, or an administrator, can remove it.");
  }
  await emojiRepo.remove(id, workspaceId);
  await audit({ actorId: user.id, action: "emoji.removed", category: "system", severity: "info", target: `:${emoji.name}:`, request });
  return noContent();
});
