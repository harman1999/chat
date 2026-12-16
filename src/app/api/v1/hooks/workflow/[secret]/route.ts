import { z } from "zod";
import { readBytes } from "@server/lib/body";
import { handler, json, problem } from "@server/lib/http";
import type { RateLimitRule } from "@server/lib/rate-limit";
import { runWebhookWorkflow } from "@server/lib/workflow-engine";

/** Called by machines, so bucketed by IP and allowed more than a person would need (a workflow itself still runs at most 30 times a minute). */
const RULE: RateLimitRule = { limit: 600, windowSeconds: 60, scope: "ip", name: "workflow-webhook" };
const payload = z.object({ text: z.string().max(2000).default("") });

/**
 * Starts a workflow from outside. No session: the secret in the address is the credential, so it is shown once and kept only as a
 * hash. One answer for "no such workflow" and "switched off", so the address cannot be used to learn which secrets exist.
 */
export const POST = handler(
  async (request: Request, ctx: { params: Promise<{ secret: string }> }) => {
    const { secret } = await ctx.params;
    // A workflow's own "call a web address" step marks its request, so one workflow cannot start another (or itself) in a loop.
    if (request.headers.get("x-helix-workflow")) return problem(403, "from_workflow", "A workflow cannot start a workflow.");
    // An empty body is fine (a bare ping); anything else must be JSON like {"text": "…"}.
    // Read with a limit (the text is at most 2000 characters): no credential has been checked yet, so nobody may make the server
    // buffer a body of their choosing.
    const bytes = await readBytes(request, 16 * 1024);
    if (!bytes) return problem(413, "payload_too_large", "The body is too large.");
    const raw = bytes.toString("utf8");
    const invalid = () => problem(400, "invalid_request", "The body must be JSON like {\"text\": \"…\"}.");
    let body = { text: "" };
    if (raw.trim() !== "") {
      let json: unknown;
      try { json = JSON.parse(raw); } catch { return invalid(); }
      const parsed = payload.safeParse(json);
      if (!parsed.success) return invalid();
      body = parsed.data;
    }
    if (!(await runWebhookWorkflow(secret, body.text))) return problem(404, "not_found", "No active workflow for this address");
    return json({ ok: true }, { status: 202 });
  },
  { rateLimit: RULE, allowCrossOrigin: true },
);
