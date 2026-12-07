import { z } from "zod";
import { handler, json, noContent, parseBody, problem } from "@server/lib/http";
import { categoryName } from "@server/lib/schemas";
import { requireSession } from "@server/lib/session";
import { sidebarRepo } from "@server/repo/sidebar";

const changeSchema = z.object({ name: categoryName.optional(), position: z.number().int().min(0).max(100).optional() })
  .refine((body) => body.name !== undefined || body.position !== undefined, "Nothing to change");

/** Renames a category or moves it (`position` counts from 0 at the top). Someone else's is the same as none. */
export const PATCH = handler(async (request: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { user } = await requireSession();
  const { id } = await ctx.params;
  const result = await sidebarRepo.update(id, user.id, await parseBody(request, changeSchema));
  if (result === "missing") return problem(404, "not_found", "That category does not exist.");
  if (result === "taken") return problem(409, "name_taken", "You already have a category with that name.");
  return json({ ok: true });
});

/** Deletes it; what was in it goes back to Channels or Direct messages. */
export const DELETE = handler(async (_request: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { user } = await requireSession();
  const { id } = await ctx.params;
  if (!(await sidebarRepo.remove(id, user.id))) return problem(404, "not_found", "That category does not exist.");
  return noContent();
});
