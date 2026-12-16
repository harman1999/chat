import { handler, json, parseBody, problem } from "@server/lib/http";
import { refuseIfSensitive } from "@server/lib/dlp-http";
import { isGuest } from "@server/lib/guests";
import { requireSession } from "@server/lib/session";
import { playbookProblem } from "@server/lib/playbook-http";
import { playbookSchema } from "@server/lib/schemas";
import { playbooksRepo } from "@server/repo/playbooks";

/** The workspace's playbooks: named lists of steps that anyone can run on a channel's board. */
export const GET = handler(async () => {
  const { user, workspaceId } = await requireSession();
  // Playbooks are the company's own: a guest sees none (as with teams).
  if (await isGuest(user.id)) return json({ items: [] });
  return json({ items: await playbooksRepo.list(workspaceId) });
});

/** Anyone can make one (up to 50 per workspace, 30 steps each). */
export const POST = handler(async (request: Request) => {
  const { user, workspaceId } = await requireSession();
  if (await isGuest(user.id)) return problem(403, "forbidden", "Guests cannot make playbooks");
  const body = await parseBody(request, playbookSchema);
  const sensitive = await refuseIfSensitive(workspaceId, null, [body.name, ...body.steps], user.id);
  if (sensitive) return sensitive;
  const result = await playbooksRepo.create(workspaceId, user.id, body);
  return result.ok ? json({ id: result.value }, { status: 201 }) : playbookProblem(result);
});
