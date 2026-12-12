import { handler, json, noContent, parseBody } from "@server/lib/http";
import { preferencesSchema } from "@server/lib/schemas";
import { requireSession } from "@server/lib/session";
import { preferencesFor } from "@server/lib/startup-data";
import { usersRepo } from "@server/repo/users";

export const GET = handler(async () => {
  const { user } = await requireSession();
  return json(await preferencesFor(user));
});

export const PATCH = handler(async (request: Request) => {
  const { user } = await requireSession();
  // A closed schema: the value is merged into jsonb with `||`, so unknown keys
  // would otherwise accumulate in the document unbounded.
  const patch = await parseBody(request, preferencesSchema);
  await usersRepo.mergePreferences(user.id, patch);
  return noContent();
});
