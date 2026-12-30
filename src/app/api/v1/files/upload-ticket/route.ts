import { mayDo } from "@server/lib/permissions";
import { handler, json, parseBody, problem } from "@server/lib/http";
import { increment } from "@server/lib/metrics";
import { BLOCKED_TYPE_MESSAGE, blocksExecutables, hasExecutableName, uploadLimitBytes } from "@server/lib/upload-policy";
import { UPLOAD_RULE } from "@server/lib/rate-limit";
import { query, queryOne } from "@server/db/client";
import { uploadTicketSchema } from "@server/lib/schemas";
import { requireSession } from "@server/lib/session";
import { newAttachmentId, pendingKeyFor } from "@server/lib/storage";

/** Files a person may have uploaded but not yet sent. */
const MAX_PENDING_UPLOADS = 40;

function kindFor(name: string, mime: string): string {
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("video/")) return "video";
  if (mime.startsWith("audio/")) return "audio";
  if (/\.(zip|tar|gz|rar)$/i.test(name)) return "archive";
  if (/\.(json|ts|tsx|js|jsx|sql|sh|ya?ml)$/i.test(name)) return "code";
  return "document";
}

/**
 * Reserves an attachment row and hands back where to PUT the bytes.
 *
 * The same two-step shape a presigned S3 upload uses, so moving to object
 * storage changes only the returned URL.
 */
export const POST = handler(async (request: Request) => {
  const { user, workspaceId } = await requireSession();
  const body = await parseBody(request, uploadTicketSchema);
  if (!(await mayDo(user, "p_file_upload"))) return problem(403, "forbidden", "Your role does not allow uploading files");

  const limit = await uploadLimitBytes(workspaceId);
  if (body.sizeBytes > limit) return problem(413, "file_too_large", `Files can be at most ${Math.floor(limit / 1024 / 1024)} MB in this workspace.`);

  // Refused up front by name; the bytes are checked again when they arrive.
  if (hasExecutableName(body.fileName) && (await blocksExecutables(workspaceId))) {
    increment("upload.blocked_type", "name");
    return problem(422, "blocked_file_type", BLOCKED_TYPE_MESSAGE);
  }

  // Reservations that were never sent are swept after a day; until then a person may hold only so many,
  // so one account cannot reserve (and fill the disk with) unlimited unattached files.
  const pending = await queryOne<{ n: string }>(`SELECT count(*) AS n FROM attachments WHERE uploaded_by = $1 AND message_id IS NULL AND scheduled_message_id IS NULL`, [user.id]);
  if (Number(pending?.n ?? 0) >= MAX_PENDING_UPLOADS) {
    return problem(429, "too_many_pending_uploads", "You have a lot of files waiting to be sent. Send or remove some, then try again.", { "Retry-After": "60" });
  }

  const attachmentId = newAttachmentId();
  const mimeType = body.mimeType || "application/octet-stream";
  const storageKey = pendingKeyFor(attachmentId, user.id, body.fileName);

  await query(
    `INSERT INTO attachments (id, uploaded_by, name, kind, mime_type, size_bytes, storage_key)
     VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [attachmentId, user.id, body.fileName, kindFor(body.fileName, mimeType), mimeType, body.sizeBytes, storageKey],
  );

  return json({ attachmentId, uploadUrl: `/api/v1/files/${attachmentId}/content` });
}, { rateLimit: UPLOAD_RULE });
