import { handler, noContent, problem } from "@server/lib/http";
import { query, queryOne } from "@server/db/client";
import { heldMessage } from "@server/repo/legal-holds";
import { requireSession } from "@server/lib/session";
import { storage } from "@server/lib/storage";

export const DELETE = handler(async (_request: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { user } = await requireSession();
  const { id } = await ctx.params;

  const attachment = await queryOne<{ storage_key: string; uploaded_by: string }>(
    `SELECT storage_key, uploaded_by FROM attachments WHERE id = $1`,
    [id],
  );
  if (!attachment) return problem(404, "not_found", "Attachment not found");
  if (attachment.uploaded_by !== user.id) {
    return problem(403, "forbidden", "You can only delete your own files");
  }

  // A file on a held message stays until the hold is released.
  const held = await queryOne(
    `SELECT 1 FROM attachments a JOIN messages m ON m.id = a.message_id WHERE a.id = $1 AND ${heldMessage("m")}`,
    [id],
  );
  if (held) return problem(409, "legal_hold", "This file is under a legal hold and cannot be deleted.");

  await storage.remove(attachment.storage_key);
  await query(`DELETE FROM attachments WHERE id = $1`, [id]);
  return noContent();
});
