import { sniffAudio } from "@server/lib/audio";
import { sniffImage } from "@server/lib/images";
import { audit } from "@server/lib/audit";
import { readBytes, handler, noContent, problem } from "@server/lib/http";
import { increment } from "@server/lib/metrics";
import { checkUpload } from "@server/lib/scan";
import { BLOCKED_TYPE_MESSAGE, blocksExecutables, looksExecutable } from "@server/lib/upload-policy";
import { UPLOAD_RULE } from "@server/lib/rate-limit";
import { query, queryOne } from "@server/db/client";
import { requireSession } from "@server/lib/session";
import { storage } from "@server/lib/storage";
import { MAX_UPLOAD_BYTES } from "@/lib/upload-limit";
import { acquireUpload } from "@server/lib/in-flight";

interface AttachmentRow {
  storage_key: string;
  mime_type: string;
  name: string;
  uploaded_by: string;
  channel_id: string | null;
  size_bytes: string;
  scan_status: string | null;
  message_deleted: boolean;
}

/** Hard ceiling, independent of what the ticket declared. */

async function load(id: string) {
  return queryOne<AttachmentRow>(
    `SELECT storage_key, mime_type, name, uploaded_by, channel_id, size_bytes, scan_status,
            EXISTS (SELECT 1 FROM messages dm WHERE dm.id = a.message_id AND dm.deleted_at IS NOT NULL) AS message_deleted
     FROM attachments a WHERE a.id = $1`,
    [id],
  );
}

export const PUT = handler(async (request: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { user, workspaceId } = await requireSession();
  const { id } = await ctx.params;

  const attachment = await load(id);
  if (!attachment) return problem(404, "not_found", "Attachment not found");
  if (attachment.uploaded_by !== user.id) {
    return problem(403, "forbidden", "This upload belongs to someone else");
  }

  // One upload per reservation: a second PUT would replace a file others may already be reading.
  if (await storage.exists(attachment.storage_key)) return problem(409, "already_uploaded", "This file was already uploaded");

  // A place among the uploads in flight: each one is held whole in memory, so how many run at once is capped (per person, and in
  // total by size). Checked before a byte is read, so a refused upload costs nothing.
  const place = await acquireUpload(user.id, Number(attachment.size_bytes));
  if ("refused" in place) {
    return problem(
      429,
      "too_many_uploads",
      place.refused === "user_cap"
        ? "You already have several uploads running. Wait for them to finish, then try again."
        : "The server is busy receiving other uploads. Please try again in a few seconds.",
      { "Retry-After": "5" },
    );
  }
  try {
    // The size cap at ticket time applies to a client-*declared* size, so the
    // bytes actually sent are counted as they arrive (a chunked body declares no
    // length), then reconciled against the reservation.
    const data = await readBytes(request, Math.min(MAX_UPLOAD_BYTES, Number(attachment.size_bytes)));
    if (!data) return problem(413, "size_mismatch", "Upload is larger than the reserved size");
    if (data.byteLength > Number(attachment.size_bytes)) {
      return problem(413, "size_mismatch", "Upload is larger than the reserved size");
    }

    // What the bytes are, not what the name says.
    if (looksExecutable(data) && (await blocksExecutables(workspaceId))) {
      increment("upload.blocked_type", "bytes");
      await query(`DELETE FROM attachments WHERE id = $1`, [id]);
      return problem(422, "blocked_file_type", BLOCKED_TYPE_MESSAGE);
    }

    // Scanned before it is stored, so an infected file never lands on disk or reaches anyone.
    const verdict = await checkUpload(data);
    if (!verdict.allow) {
      if (verdict.reason === "infected") {
        await query(`DELETE FROM attachments WHERE id = $1`, [id]);
        await audit({ actorId: user.id, action: "upload.malware_blocked", category: "system", severity: "critical", target: `${attachment.name} (${verdict.signature})`, request });
        return problem(422, "malware_detected", "This file was blocked because it appears to contain malware.");
      }
      // The scanner could not give an answer: the reservation stays, so the same upload can be retried.
      return problem(503, "scan_unavailable", "The file could not be checked for malware just now. Please try again in a minute.", { "Retry-After": "30" });
    }

    await storage.put(attachment.storage_key, data);
    // Record what actually landed, so storage totals reflect bytes on disk.
    // and whether it was actually scanned (not with the scanner off, or failing open), so a later rescan knows.
    await query(
      `UPDATE attachments SET size_bytes = $2,
              scan_status = CASE WHEN $3::boolean THEN 'clean' END,
              scanned_at  = CASE WHEN $3::boolean THEN now() END
       WHERE id = $1`,
      [id, data.byteLength, verdict.scanned],
    );
    return noContent();
  } finally {
    await place.lease.release();
  }
}, { rateLimit: UPLOAD_RULE });

/** PNG, JPEG, WebP or GIF by their opening bytes — never by what the uploader said. */
function sniffServableImage(data: Buffer): string | null {
  const png = sniffImage(data);
  if (png) return png;
  const head = data.toString("latin1", 0, 6);
  return head === "GIF87a" || head === "GIF89a" ? "image/gif" : null;
}

/**
 * A real audio container (voice messages, or any audio file), by its bytes — gated on the attachment's
 * own declared type too, so a video file (also a "ftyp" container) is never relabelled as playable
 * audio; it stays an opaque download exactly as before. Still never on the declared type alone: a
 * script or page named and claimed as "audio/*" still has to actually be one of these formats.
 */
function sniffServableAudio(data: Buffer, declaredMimeType: string): string | null {
  if (!declaredMimeType.startsWith("audio/")) return null;
  return sniffAudio(data);
}

export const GET = handler(async (_request: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { user } = await requireSession();
  const { id } = await ctx.params;

  const attachment = await load(id);
  if (!attachment) return problem(404, "not_found", "Attachment not found");
  // The message was deleted (under a legal hold its files are kept for the hold, not for the channel).
  if (attachment.message_deleted) return problem(404, "not_found", "Attachment not found");

  // An attachment attached to a channel is readable only by its members.
  if (attachment.channel_id) {
    const member = await queryOne<{ ok: boolean }>(
      `SELECT true AS ok FROM channel_members WHERE channel_id = $1 AND user_id = $2`,
      [attachment.channel_id, user.id],
    );
    if (!member) return problem(403, "forbidden", "You cannot access this file");
  } else if (attachment.uploaded_by !== user.id) {
    return problem(403, "forbidden", "You cannot access this file");
  }

  // Flagged by a later scan (scripts/rescan-files.ts): kept for the administrator to look at, served to no one.
  if (attachment.scan_status === "infected") {
    return problem(403, "malware_detected", "This file was blocked because it appears to contain malware.");
  }

  if (!(await storage.exists(attachment.storage_key))) {
    return problem(404, "not_found", "File contents are missing");
  }

  const data = await storage.get(attachment.storage_key);

  // The type the uploader *declared* is not trusted: an HTML or SVG file served
  // as such from this origin runs as the app, with the viewer's session — one
  // click on a shared file would be an account takeover. Only a file whose bytes
  // really are a raster image, or really are audio, is shown or played in the
  // page; everything else is sent as an opaque download.
  const servable = sniffServableImage(data) ?? sniffServableAudio(data, attachment.mime_type);
  const name = attachment.name.replace(/[\u0000-\u001f\u007f"\\/]/g, "_").slice(0, 200) || "file";
  return new Response(new Uint8Array(data), {
    headers: {
      "Content-Type": servable ?? "application/octet-stream",
      "Content-Disposition": `${servable ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(name)}`,
      "X-Content-Type-Options": "nosniff",
      // Belt and braces: even if something rendered it, nothing in it may run,
      // load, or reach the network.
      "Content-Security-Policy": "sandbox; default-src 'none'",
      "Cross-Origin-Resource-Policy": "same-origin",
      "Cache-Control": "private, max-age=3600",
    },
  });
});
