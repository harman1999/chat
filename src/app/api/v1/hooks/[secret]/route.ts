import { checkTextForChannel, dlpBlockedMessage, recordFlag } from "@server/lib/dlp";
import { handler, json, parseBody, problem } from "@server/lib/http";
import { publish } from "@server/lib/events";
import { incomingWebhookPayloadSchema } from "@server/lib/schemas";
import { integrationsRepo } from "@server/repo/integrations";
import { channelsRepo } from "@server/repo/channels";
import { messagesRepo } from "@server/repo/messages";
import type { RateLimitRule } from "@server/lib/rate-limit";

/**
 * A webhook is called by machines, so it is bucketed by IP and allowed a much
 * higher rate than a person would ever need.
 */
const WEBHOOK_RULE: RateLimitRule = {
  limit: 600,
  windowSeconds: 60,
  scope: "ip",
  name: "incoming-webhook",
};

/**
 * Receives a post from an external system.
 *
 * The only endpoint in the API with no session: the secret in the path *is* the
 * credential. That makes the URL itself sensitive, which is why it is shown
 * once at creation and stored only as a hash.
 */
export const POST = handler(
  async (request: Request, ctx: { params: Promise<{ secret: string }> }) => {
    const { secret } = await ctx.params;
    const hook = await integrationsRepo.findIncomingBySecret(secret);

    // One answer for "no such webhook" and "disabled webhook", so the endpoint
    // cannot be used to discover which secrets exist.
    if (!hook || !hook.is_enabled) {
      return problem(404, "not_found", "No active webhook for this URL");
    }

    // The bot must still be in the channel: when a channel share ends or the bot is removed, the web address stops working (it
    // would otherwise keep posting into a channel its owner no longer belongs to). Same answer as an unknown address.
    if (!(await channelsRepo.isMember(hook.channel_id, hook.bot_user_id))) {
      return problem(404, "not_found", "No active webhook for this URL");
    }

    const body = await parseBody(request, incomingWebhookPayloadSchema);

    // The same data policy as people's messages: a blocked post is refused, so the sender sees why.
    // The channel's own rules too: a channel shared from another workspace belongs to its host.
    const verdict = await checkTextForChannel(hook.workspace_id, await channelsRepo.hostWorkspaceOf(hook.channel_id), body.text);
    if (verdict.blocked.length > 0) return problem(422, "dlp_blocked", dlpBlockedMessage(verdict.blocked));

    const message = await messagesRepo.create({
      channelId: hook.channel_id,
      authorId: hook.bot_user_id,
      body: body.text,
      threadRootId: null,
    });

    if (verdict.flagged.length > 0) await recordFlag(hook.bot_user_id, message.id, verdict.flagged);
    await integrationsRepo.recordIncomingUse(hook.id);
    await publish("message.created", message, { channelId: hook.channel_id });

    return json({ ok: true, messageId: message.id }, { status: 201 });
  },
  { rateLimit: WEBHOOK_RULE, allowCrossOrigin: true },
);
