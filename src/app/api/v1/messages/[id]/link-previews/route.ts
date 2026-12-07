import { query } from "@server/db/client";
import { requireMessageAccess } from "@server/lib/access";
import { env } from "@server/env";
import { handler, json } from "@server/lib/http";
import { extractUrls } from "@server/lib/link-preview";
import { LINK_PREVIEW_RULE } from "@server/lib/rate-limit";
import { requireSession } from "@server/lib/session";
import { linkPreviewsRepo } from "@server/repo/link-previews";

/**
 * What the pages linked from a message say about themselves, for anyone who can read the message.
 *
 * Tied to a message on purpose: the addresses come from the message's own text, never from the request,
 * so this is not a way to ask the server to fetch an arbitrary address. Pages are fetched by the server
 * (the viewer's browser never contacts them) and kept for a day.
 */
export const GET = handler(async (_request: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { user } = await requireSession();
  const { id } = await ctx.params;
  await requireMessageAccess(id, user.id);
  if (!env.linkPreviews) return json({ items: [] });

  const rows = await query<{ body: string }>(`SELECT body FROM messages WHERE id = $1 AND deleted_at IS NULL`, [id]);
  if (rows.length === 0) return json({ items: [] });
  const found = await Promise.all(extractUrls(rows[0].body).map((url) => linkPreviewsRepo.forUrl(url)));
  return json({ items: found.filter((preview) => preview !== null) });
}, { rateLimit: LINK_PREVIEW_RULE });
