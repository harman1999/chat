import { env } from "../env";

/**
 * Inline message translation, via DeepL (or anything that speaks its request shape —
 * `DEEPL_API_URL` can point at a self-hosted gateway).
 *
 * One provider rather than a pluggable list: this is one workspace's own installation,
 * not a multi-tenant product that has to please every customer's vendor preference.
 */

/** The languages offered in the "Translate to" menu — kept short on purpose, not DeepL's full list. */
export const TRANSLATE_LANGUAGES = [
  "en", "es", "fr", "de", "it", "pt", "nl", "pl", "ru", "ja", "zh", "ko", "ar", "hi", "tr",
] as const;
export type TranslateLanguage = (typeof TRANSLATE_LANGUAGES)[number];

export function translateEnabled(): boolean {
  return Boolean(env.translateApiKey);
}

export interface Translation {
  text: string;
  /** What DeepL detected the original to be in, lowercased (e.g. "en"). */
  sourceLang: string;
}

/**
 * Translates one piece of text. Never throws: a provider outage, a bad key or a timeout all
 * come back as `null`, the same as a mail server being unreachable — the caller decides how
 * to tell the person it did not work this time.
 */
export async function translate(text: string, targetLang: TranslateLanguage): Promise<Translation | null> {
  if (!env.translateApiKey) return null;
  try {
    const response = await fetch(env.translateApiUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `DeepL-Auth-Key ${env.translateApiKey}`,
      },
      body: JSON.stringify({ text: [text], target_lang: targetLang.toUpperCase() }),
      signal: AbortSignal.timeout(8_000),
    });
    if (!response.ok) return null;
    const data = (await response.json()) as { translations?: { text: string; detected_source_language: string }[] };
    const first = data.translations?.[0];
    if (!first) return null;
    return { text: first.text, sourceLang: first.detected_source_language.toLowerCase() };
  } catch {
    return null;
  }
}
