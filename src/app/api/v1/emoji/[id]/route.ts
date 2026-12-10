import { audit } from "@server/lib/audit";
import { z } from "zod";
import { handler, noContent, parseBody, problem } from "@server/lib/http";
import { hasPermission } from "@server/lib/permissions";
import { requireSession } from "@server/lib/session";
import { EMOJI_NAME, emojiRepo } from "@server/repo/emoji";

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

const renameSchema = z.object({ name: z.string().trim().toLowerCase().regex(EMOJI_NAME, "Use 2 to 32 lowercase letters, digits or underscores for the name.") });

/** Gives an emoji another name, with its reactions — by whoever added it, or an administrator. */
export const PATCH = handler(async (request: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { user, workspaceId } = await requireSession();
  const { id } = await ctx.params;
  const { name } = await parseBody(request, renameSchema);
  const emoji = await emojiRepo.get(id, workspaceId);
  if (!emoji) return problem(404, "not_found", "That emoji does not exist.");
  if (emoji.created_by !== user.id && !(await hasPermission(user.id, "p_admin_settings"))) {
    return problem(403, "forbidden", "Only the person who added it, or an administrator, can rename it.");
  }
  const renamed = await emojiRepo.rename(id, workspaceId, name);
  if (!renamed.ok) return renamed.reason === "taken" ? problem(409, "name_taken", `There is already an emoji called :${name}:.`) : problem(404, "not_found", "That emoji does not exist.");
  await audit({ actorId: user.id, action: "emoji.renamed", category: "system", severity: "info", target: `:${renamed.from}: → :${name}:`, request });
  return noContent();
});
