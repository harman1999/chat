import { createHash } from "node:crypto";
import { query, queryOne } from "../db/client";
import { fetchPreview, type LinkPreview } from "../lib/link-preview";

/** How long what a page said is kept, and how long "nothing there" is remembered. */
const KEEP_FOUND_HOURS = 24;
const KEEP_MISSING_HOURS = 1;

const hashOf = (url: string) => createHash("sha256").update(url).digest("hex");

export const linkPreviewsRepo = {
  /** From the cache when it is fresh, otherwise fetched now (and remembered either way). */
  async forUrl(url: string): Promise<LinkPreview | null> {
    const hash = hashOf(url);
    const cached = await queryOne<{ found: boolean; title: string; description: string; site_name: string }>(
      `SELECT found, title, description, site_name FROM link_previews
        WHERE url_hash = $1 AND fetched_at > now() - (CASE WHEN found THEN $2::int ELSE $3::int END) * interval '1 hour'`,
      [hash, KEEP_FOUND_HOURS, KEEP_MISSING_HOURS],
    );
    if (cached) return cached.found ? { url, title: cached.title, description: cached.description, siteName: cached.site_name } : null;

    const fresh = await fetchPreview(url);
    await query(
      `INSERT INTO link_previews (url_hash, url, found, title, description, site_name, fetched_at)
       VALUES ($1,$2,$3,$4,$5,$6,now())
       ON CONFLICT (url_hash) DO UPDATE SET found = $3, title = $4, description = $5, site_name = $6, fetched_at = now()`,
      [hash, url, Boolean(fresh), fresh?.title ?? "", fresh?.description ?? "", fresh?.siteName ?? ""],
    );
    return fresh;
  },

  /** Old entries are removed so the table does not grow without end. */
  async prune(): Promise<void> {
    await query(`DELETE FROM link_previews WHERE fetched_at < now() - interval '7 days'`);
  },
};
