import { query } from "@server/db/client";
import { requireMessageAccess } from "@server/lib/access";
import { env } from "@server/env";
import { handler, problem } from "@server/lib/http";
import { imageHeaders } from "@server/lib/images";
import { extractUrls } from "@server/lib/link-preview";
import { LINK_PREVIEW_RULE } from "@server/lib/rate-limit";
import { requireSession } from "@server/lib/session";
import { linkPreviewsRepo } from "@server/repo/link-previews";

/**
 * The picture on one of a message's link cards, served from this app, so the reader's browser never contacts the
 * linked site. Named by the message and the link's position in it (0, 1 or 2), never by an address; the address
 * comes from the message's own text. Only people who can read the message, and nothing while the author has
 * removed the cards. Anything missing is a plain 404, the same as "no picture".
 */
export const GET = handler(async (_request: Request, ctx: { params: Promise<{ id: string; index: string }> }) => {
  const { user } = await requireSession();
  const { id, index } = await ctx.params;
  await requireMessageAccess(id, user.id);
  if (!env.linkPreviews || !/^[0-2]$/.test(index)) return problem(404, "not_found", "No picture");

  const rows = await query<{ body: string; link_previews_hidden: boolean }>(
    `SELECT body, link_previews_hidden FROM messages WHERE id = $1 AND deleted_at IS NULL`,
    [id],
  );
  const url = rows.length > 0 && !rows[0].link_previews_hidden ? extractUrls(rows[0].body)[Number(index)] : undefined;
  const image = url ? await linkPreviewsRepo.imageFor(url) : null;
  if (!image) return problem(404, "not_found", "No picture");
  return new Response(new Uint8Array(image.data), {
    headers: { ...imageHeaders(image.mime), "Cache-Control": "private, max-age=3600" }, // not immutable: the page may change its picture
  });
}, { rateLimit: LINK_PREVIEW_RULE });
