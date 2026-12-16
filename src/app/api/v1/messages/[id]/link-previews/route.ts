import { z } from "zod";
import { query } from "@server/db/client";
import { requireMessageAccess } from "@server/lib/access";
import { env } from "@server/env";
import { handler, json, noContent, parseBody, problem } from "@server/lib/http";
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

  const rows = await query<{ body: string; link_previews_hidden: boolean }>(
    `SELECT body, link_previews_hidden FROM messages WHERE id = $1 AND deleted_at IS NULL`,
    [id],
  );
  // Removed by the author: nothing is fetched, and nothing is shown to anyone.
  if (rows.length === 0 || rows[0].link_previews_hidden) return json({ items: [] });
  const urls = extractUrls(rows[0].body);
  const found = await Promise.all(urls.map((url) => linkPreviewsRepo.forUrl(url)));
  // The picture, when there is one, is asked for by the link's position in the message, never by an address.
  const items = found.flatMap((preview, index) =>
    preview ? [{ url: preview.url, title: preview.title, description: preview.description, siteName: preview.siteName, image: preview.hasImage ? `/api/v1/messages/${encodeURIComponent(id)}/link-previews/${index}/image` : null }] : [],
  );
  return json({ items });
}, { rateLimit: LINK_PREVIEW_RULE });

const hideSchema = z.object({ hidden: z.boolean() });

/**
 * The author removes the link cards from their own message (or brings them back). Only the author: someone else
 * cannot take away what a message's author chose to share, and an administrator who wants a link gone edits or
 * deletes the message through moderation.
 */
export const PUT = handler(async (request: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { user } = await requireSession();
  const { id } = await ctx.params;
  await requireMessageAccess(id, user.id);
  const { hidden } = await parseBody(request, hideSchema);
  const rows = await query<{ id: string }>(
    `UPDATE messages SET link_previews_hidden = $3 WHERE id = $1 AND author_id = $2 AND deleted_at IS NULL RETURNING id`,
    [id, user.id, hidden],
  );
  if (rows.length === 0) return problem(403, "forbidden", "Only the person who wrote a message can remove its link cards");
  return noContent();
});
