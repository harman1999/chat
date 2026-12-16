import { createHash } from "node:crypto";
import { query, queryOne } from "../db/client";
import type { ImageMime } from "../lib/images";
import { fetchPreview, type LinkPreview } from "../lib/link-preview";

/** A card as the client gets it: `hasImage` says there is a picture to ask for. */
export type StoredPreview = LinkPreview & { hasImage: boolean };

/** How long what a page said is kept, and how long "nothing there" is remembered. */
const KEEP_FOUND_HOURS = 24;
const KEEP_MISSING_HOURS = 1;

const hashOf = (url: string) => createHash("sha256").update(url).digest("hex");

export const linkPreviewsRepo = {
  /** From the cache when it is fresh, otherwise fetched now (and remembered either way). */
  async forUrl(url: string): Promise<StoredPreview | null> {
    const hash = hashOf(url);
    const cached = await queryOne<{ found: boolean; title: string; description: string; site_name: string; has_image: boolean }>(
      `SELECT found, title, description, site_name, (image IS NOT NULL) AS has_image FROM link_previews
        WHERE url_hash = $1 AND fetched_at > now() - (CASE WHEN found THEN $2::int ELSE $3::int END) * interval '1 hour'`,
      [hash, KEEP_FOUND_HOURS, KEEP_MISSING_HOURS],
    );
    if (cached) {
      return cached.found ? { url, title: cached.title, description: cached.description, siteName: cached.site_name, hasImage: cached.has_image } : null;
    }

    const fresh = await fetchPreview(url);
    await query(
      `INSERT INTO link_previews (url_hash, url, found, title, description, site_name, image, image_mime, fetched_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,now())
       ON CONFLICT (url_hash) DO UPDATE SET found = $3, title = $4, description = $5, site_name = $6, image = $7, image_mime = $8, fetched_at = now()`,
      [hash, url, Boolean(fresh), fresh?.title ?? "", fresh?.description ?? "", fresh?.siteName ?? "", fresh?.image?.data ?? null, fresh?.image?.mime ?? null],
    );
    return fresh ? { url: fresh.url, title: fresh.title, description: fresh.description, siteName: fresh.siteName, hasImage: Boolean(fresh.image) } : null;
  },

  /** The picture kept for an address (only if the entry is still fresh), or null. */
  async imageFor(url: string): Promise<{ data: Buffer; mime: ImageMime } | null> {
    const row = await queryOne<{ image: Buffer; image_mime: ImageMime }>(
      `SELECT image, image_mime FROM link_previews
        WHERE url_hash = $1 AND found AND image IS NOT NULL AND fetched_at > now() - $2::int * interval '1 hour'`,
      [hashOf(url), KEEP_FOUND_HOURS],
    );
    return row ? { data: row.image, mime: row.image_mime } : null;
  },

  /** Old entries are removed so the table does not grow without end. */
  async prune(): Promise<void> {
    await query(`DELETE FROM link_previews WHERE fetched_at < now() - interval '7 days'`);
  },
};
