import { handler, noContent, parseBody, problem } from "@server/lib/http";
import { queryOne } from "@server/db/client";
import { profileSchema } from "@server/lib/schemas";
import { requireSession } from "@server/lib/session";
import { usersRepo } from "@server/repo/users";

export const PATCH = handler(async (request: Request) => {
  const { user, workspaceId } = await requireSession();
  const body = await parseBody(request, profileSchema);

  // Not a name someone else here already goes by (case and spacing aside): a member called "Dana Admin" next to the real one is how a
  // message from the wrong person gets believed.
  const plain = (value: string) => value.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
  for (const [next, current] of [[body.displayName, user.displayName], [body.fullName, user.fullName]] as const) {
    if (next === undefined || plain(next) === plain(current)) continue;
    const clash = await queryOne(
      `SELECT 1 FROM users WHERE workspace_id = $1 AND id <> $2 AND account_status <> 'deactivated'
         AND (lower(regexp_replace(display_name, '\\s+', ' ', 'g')) = $3 OR lower(regexp_replace(full_name, '\\s+', ' ', 'g')) = $3 OR lower(username) = $3)`,
      [workspaceId, user.id, plain(next)],
    );
    if (clash) return problem(409, "name_taken", "Someone here already goes by that name. Add something that tells you apart, such as your team.");
  }

  await usersRepo.updateProfile(user.id, {
    displayName: body.displayName ?? user.displayName,
    fullName: body.fullName ?? user.fullName,
    title: body.title ?? user.title,
    department: body.department ?? user.department,
    timezone: body.timezone ?? user.timezone,
  });
  return noContent();
});
