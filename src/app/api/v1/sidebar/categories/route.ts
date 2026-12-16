import { z } from "zod";
import { handler, json, parseBody, problem } from "@server/lib/http";
import { requireSession } from "@server/lib/session";
import { categoryName } from "@server/lib/schemas";
import { MAX_CATEGORIES, sidebarRepo } from "@server/repo/sidebar";

/** The signed-in person's own sidebar categories in this workspace. Nobody else's are ever shown. */
export const GET = handler(async () => {
  const { user, workspaceId } = await requireSession();
  return json({ items: await sidebarRepo.list(user.id, workspaceId) });
});

export const POST = handler(async (request: Request) => {
  const { user, workspaceId } = await requireSession();
  const { name } = await parseBody(request, z.object({ name: categoryName }));
  const made = await sidebarRepo.create(user.id, workspaceId, name);
  if (!made.ok) {
    return made.reason === "taken"
      ? problem(409, "name_taken", "You already have a category with that name.")
      : problem(409, "too_many_categories", `You can have at most ${MAX_CATEGORIES} categories.`);
  }
  return json(made.category, { status: 201 });
});
