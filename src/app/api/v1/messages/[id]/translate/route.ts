import { requireMessageAccess } from "@server/lib/access";
import { handler, json, parseBody, problem } from "@server/lib/http";
import { TRANSLATE_RULE } from "@server/lib/rate-limit";
import { translateSchema } from "@server/lib/schemas";
import { requireSession } from "@server/lib/session";
import { translate, translateEnabled } from "@server/lib/translate";
import { messagesRepo } from "@server/repo/messages";

/**
 * Translates one message, for the person asking only — nothing is stored, broadcast or
 * shown to anyone else, so there is no "whose translation is this" to keep straight.
 */
export const POST = handler(async (request: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { user } = await requireSession();
  const { id } = await ctx.params;
  await requireMessageAccess(id, user.id);
  if (!translateEnabled()) return problem(503, "not_configured", "Translation is not set up for this workspace.");

  const body = await parseBody(request, translateSchema);
  const message = await messagesRepo.get(id, user.id);
  if (!message || !message.body.trim()) return problem(422, "nothing_to_translate", "There is no text here to translate.");

  const result = await translate(message.body, body.targetLang);
  if (!result) return problem(502, "translation_failed", "The translator did not answer. Try again in a moment.");
  return json({ text: result.text, sourceLang: result.sourceLang, targetLang: body.targetLang });
}, { rateLimit: TRANSLATE_RULE });
