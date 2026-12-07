/**
 * Watch words ("keywords" in Settings → Notifications): which of a person's words appear in a message.
 *
 * Whole words only and case-insensitive, so "deploy" matches "Deploy!" and "to deploy" but not "redeployment";
 * a word with a hyphen or punctuation inside ("on-call") matches as written. Letters and digits from any
 * language count as part of a word. Pure, so the rules can be read and tested in one place.
 */
const MAX_WORDS = 50;
const MAX_WORD_LENGTH = 80;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** The first of `words` that appears in `text`, as the person wrote it in their list; null if none. */
export function matchingWatchWord(text: string, words: unknown): string | null {
  if (!Array.isArray(words) || !text) return null;
  for (const raw of words.slice(0, MAX_WORDS)) {
    if (typeof raw !== "string") continue;
    const word = raw.trim();
    if (!word || word.length > MAX_WORD_LENGTH) continue;
    const pattern = new RegExp(`(?<![\\p{L}\\p{N}_])${escapeRegExp(word)}(?![\\p{L}\\p{N}_])`, "iu");
    if (pattern.test(text)) return word;
  }
  return null;
}
