/**
 * Reads `/poll` the way it is typed in the composer: one line per thing, the
 * question first and then each option, for example:
 *
 *   /poll
 *   What should we have for lunch?
 *   Pizza
 *   Tacos
 *   Sushi
 *
 * Nothing is guessed: a line count outside 1 question + 2–10 options is an error
 * naming exactly what is wrong, not a poll quietly missing an option.
 */

export type PollParse =
  | { ok: true; question: string; options: string[] }
  | { ok: false; reason: string };

export const POLL_EXAMPLE = "/poll\nWhat should we have for lunch?\nPizza\nTacos\nSushi";

export const MIN_POLL_OPTIONS = 2;
export const MAX_POLL_OPTIONS = 10;

export function parsePoll(input: string): PollParse {
  const lines = input
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  if (lines.length === 0) {
    return { ok: false, reason: `Give a question and at least ${MIN_POLL_OPTIONS} options, one per line, for example:\n${POLL_EXAMPLE}` };
  }
  const [question, ...options] = lines;
  if (options.length < MIN_POLL_OPTIONS) {
    return { ok: false, reason: `A poll needs at least ${MIN_POLL_OPTIONS} options, one per line after the question.` };
  }
  if (options.length > MAX_POLL_OPTIONS) {
    return { ok: false, reason: `A poll can have at most ${MAX_POLL_OPTIONS} options.` };
  }
  if (question.length > 12_000) {
    return { ok: false, reason: "That question is too long." };
  }
  const tooLong = options.find((option) => option.length > 200);
  if (tooLong) return { ok: false, reason: `"${tooLong}" is too long for an option (200 characters at most).` };

  return { ok: true, question, options };
}
