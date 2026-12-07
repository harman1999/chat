import { handler, problem } from "@server/lib/http";
import { imageHeaders } from "@server/lib/images";
import { requireSession } from "@server/lib/session";
import { storage } from "@server/lib/storage";
import { emojiRepo } from "@server/repo/emoji";

/** The image, for the workspace's own members. Anyone else gets 404, so ids are not confirmed. */
export const GET = handler(async (_request: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { workspaceId } = await requireSession();
  const { id } = await ctx.params;
  const emoji = await emojiRepo.get(id, workspaceId);
  if (!emoji || !(await storage.exists(emoji.storage_key))) return problem(404, "not_found", "No such emoji");
  return new Response(new Uint8Array(await storage.get(emoji.storage_key)), { headers: imageHeaders(emoji.mime) });
});
