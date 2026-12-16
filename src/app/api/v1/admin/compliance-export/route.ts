import { z } from "zod";
import { audit } from "@server/lib/audit";
import { handler, problem } from "@server/lib/http";
import { requirePermission } from "@server/lib/permissions";
import { EXPORT_RULE } from "@server/lib/rate-limit";
import { requireUserSession } from "@server/lib/session";
import { exportPage, type ExportFilter } from "@server/repo/compliance";

const when = z.string().max(40).refine((v) => !Number.isNaN(Date.parse(v)), "not a date");
const paramsSchema = z.object({
  from: when.optional(),
  to: when.optional(),
  channelId: z.string().min(1).max(200).optional(),
  userId: z.string().min(1).max(200).optional(),
});

/**
 * Downloads every message in a range as newline-delimited JSON, one message to a line, oldest first —
 * channels and direct messages alike, deleted ones included (with the earlier words a legal hold kept).
 * It is streamed a page at a time, so a large workspace does not sit in memory. Each export is audited.
 *
 * `?from=` and `?to=` (a date; `to` is exclusive), `?channelId=` and `?userId=` (an author) narrow it.
 */
export const GET = handler(async (request: Request) => {
  const { user, workspaceId } = await requireUserSession();
  await requirePermission(user.id, "p_admin_settings");
  if (user.role !== "owner") return problem(403, "owner_only", "Only the Owner can export the workspace's messages.");
  const url = new URL(request.url);
  const parsed = paramsSchema.safeParse(Object.fromEntries(url.searchParams));
  if (!parsed.success) return problem(400, "invalid_request", "from and to must be dates");
  const filter: ExportFilter = {
    from: parsed.data.from ? new Date(parsed.data.from) : null,
    to: parsed.data.to ? new Date(parsed.data.to) : null,
    channelId: parsed.data.channelId ?? null,
    userId: parsed.data.userId ?? null,
  };

  await audit({
    actorId: user.id, action: "compliance.exported", category: "system", severity: "critical", request,
    target: [filter.from && `from ${filter.from.toISOString()}`, filter.to && `to ${filter.to.toISOString()}`,
      filter.channelId && `channel ${filter.channelId}`, filter.userId && `author ${filter.userId}`].filter(Boolean).join(", ") || "all messages",
  });

  const encoder = new TextEncoder();
  let after: { createdAt: string; id: string } | null = null;
  let finished = false;
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (finished) return controller.close();
      const { records, last } = await exportPage(workspaceId, filter, after);
      if (records.length === 0) {
        finished = true;
        return controller.close();
      }
      after = last;
      controller.enqueue(encoder.encode(records.map((r) => JSON.stringify(r)).join("\n") + "\n"));
    },
  });
  const stamp = new Date().toISOString().slice(0, 10);
  return new Response(stream, {
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Content-Disposition": `attachment; filename="helix-export-${stamp}.ndjson"`,
      "Cache-Control": "no-store",
    },
  });
}, { rateLimit: EXPORT_RULE });
