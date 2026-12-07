import { handler, json, parseBody } from "@server/lib/http";
import { requireSession } from "@server/lib/session";
import { playbookProblem } from "@server/lib/playbook-http";
import { playbookSchema } from "@server/lib/schemas";
import { playbooksRepo } from "@server/repo/playbooks";

/** The workspace's playbooks: named lists of steps that anyone can run on a channel's board. */
export const GET = handler(async () => {
  const { workspaceId } = await requireSession();
  return json({ items: await playbooksRepo.list(workspaceId) });
});

/** Anyone can make one (up to 50 per workspace, 30 steps each). */
export const POST = handler(async (request: Request) => {
  const { user, workspaceId } = await requireSession();
  const body = await parseBody(request, playbookSchema);
  const result = await playbooksRepo.create(workspaceId, user.id, body);
  return result.ok ? json({ id: result.value }, { status: 201 }) : playbookProblem(result);
});
