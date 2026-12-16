/**
 * Reads `/remind …` the way people type it:
 *
 *   in 20 minutes call Anna          in 2 hours · in 3 days · in a week
 *   tomorrow at 9 send the report    tomorrow 9:30am … · today at 17:00 … · tonight …
 *   friday 15:30 pay the invoice     next monday … · on friday … · on 2026-12-24 at 10 …
 *   at 5pm stand-up                  the next 5pm (today if it is still ahead, else tomorrow)
 *
 * and an optional "me", "to", "that" or "about" between the time and the note. Worked out in the browser, in the
 * person's own time zone, and sent to the server as an exact instant. Nothing here guesses silently: a time it
 * cannot read is an error that shows examples, and the answer to a good one says the exact moment it chose.
 */

export type RemindParse = { ok: true; at: Date; note: string } | { ok: false; reason: string };

export const REMIND_EXAMPLES = "/remind in 2 hours call Anna  ·  /remind tomorrow at 9 send the report  ·  /remind friday 15:30 pay the invoice";

const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const UNITS: [RegExp, number][] = [
  [/^(?:minutes?|mins?)\b/, 60_000],
  [/^(?:hours?|hrs?|h)\b/, 3_600_000],
  [/^(?:days?|d)\b/, 86_400_000],
  [/^(?:weeks?|wks?|w)\b/, 7 * 86_400_000],
];
const NUMBER_WORDS: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, half: 0.5 };

/** The note is whatever follows; leading filler ("to", "that", "about", "me") is not part of it. */
function noteFrom(rest: string): string {
  return rest.replace(/^\s*(?:(?:,|:|-)\s*)?(?:(?:me|to|that|about|of)\b\s*)*/i, "").trim();
}

/** A clock time at the start of `text`: "9", "9:30", "9am", "5 pm", "17:00", "noon", "midnight". */
function clock(text: string, needsMarker: boolean): { hours: number; minutes: number; length: number } | null {
  const word = /^(noon|midnight)\b/.exec(text);
  if (word) return { hours: word[1] === "noon" ? 12 : 0, minutes: 0, length: word[0].length };
  const match = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)?(?![\d:])/i.exec(text);
  if (!match) return null;
  let hours = Number(match[1]);
  const minutes = match[2] ? Number(match[2]) : 0;
  const meridiem = match[3]?.toLowerCase().replace(/\./g, "");
  // A bare number after a day name ("friday 9") reads as a time only when it is clearly one: with minutes, am/pm, or "at".
  if (needsMarker && !match[2] && !meridiem) return null;
  if (minutes > 59) return null;
  if (meridiem) {
    if (hours < 1 || hours > 12) return null;
    hours = (hours % 12) + (meridiem === "pm" ? 12 : 0);
  } else if (hours > 23) return null;
  return { hours, minutes, length: match[0].length };
}

function atTime(day: Date, hours: number, minutes: number): Date {
  const date = new Date(day);
  date.setHours(hours, minutes, 0, 0);
  return date;
}

export function parseRemind(input: string, now: Date = new Date()): RemindParse {
  let text = input.trim().replace(/\s+/g, " ");
  const lower = () => text.toLowerCase();
  const fail = (reason: string): RemindParse => ({ ok: false, reason });
  if (!text) return fail(`Say when and what, for example: ${REMIND_EXAMPLES}`);

  // "in <n> <unit>"
  const relative = /^in (\d+(?:\.\d+)?|half an?|an|a|one|two|three|four|five|six|seven|eight|nine|ten) ?(.*)$/i.exec(text);
  if (relative) {
    const raw = relative[1].toLowerCase();
    const amount = raw.startsWith("half") ? 0.5 : (NUMBER_WORDS[raw] ?? Number(raw));
    const unit = UNITS.find(([pattern]) => pattern.test(relative[2].toLowerCase()));
    if (unit && amount > 0) {
      const unitWord = /^[a-z]+/i.exec(relative[2])![0];
      const note = noteFrom(relative[2].slice(unitWord.length));
      if (!note) return fail("What should I remind you about? Add it after the time.");
      return { ok: true, at: new Date(now.getTime() + amount * unit[1]), note };
    }
  }

  // A day, then maybe a time.
  let day: Date | null = null;
  let defaultHour = 9;
  let consumed = 0;
  const startOfToday = new Date(now);
  startOfToday.setHours(0, 0, 0, 0);
  const days = (n: number) => {
    const date = new Date(startOfToday);
    date.setDate(date.getDate() + n);
    return date;
  };
  let match: RegExpExecArray | null;
  if ((match = /^(today|tonight|tomorrow)\b/.exec(lower()))) {
    day = match[1] === "tomorrow" ? days(1) : days(0);
    if (match[1] === "tonight") defaultHour = 20;
    consumed = match[0].length;
  } else if ((match = /^(?:(?:on|next) )?(sunday|monday|tuesday|wednesday|thursday|friday|saturday|sun|mon|tue|tues|wed|thu|thur|thurs|fri|sat)\b/.exec(lower()))) {
    const index = WEEKDAYS.findIndex((name) => name.startsWith(match![1].slice(0, 3)));
    // The next one after today: "friday" said on a Friday means a week from now.
    day = days(((index - now.getDay() + 7) % 7) || 7);
    consumed = match[0].length;
  } else if ((match = /^(?:on )?(\d{4})-(\d{2})-(\d{2})\b/.exec(lower()))) {
    const [, year, month, date] = match.map(Number);
    day = new Date(year, month - 1, date);
    if (day.getFullYear() !== year || day.getMonth() !== month - 1 || day.getDate() !== date) return fail(`${match[0].replace(/^on /, "")} is not a real date.`);
    consumed = match[0].length;
  }

  text = text.slice(consumed).trimStart();
  const marker = /^at\b\s*/i.exec(text);
  const timeText = marker ? text.slice(marker[0].length) : text;
  const time = clock(timeText.toLowerCase(), Boolean(day) && !marker);

  if (!day && !marker) {
    return fail(`I could not tell when. Try: ${REMIND_EXAMPLES}`);
  }
  // "at" promises a time; one that cannot be read (25, 13pm, 9:75) is an error, never quietly part of the note.
  if (marker && !time) return fail(`I could not read the time after "at". Try: /remind tomorrow at 9:30 call Anna`);

  const rest = time ? timeText.slice(time.length) : text;
  const note = noteFrom(rest);
  if (!note) return fail("What should I remind you about? Add it after the time.");

  let at: Date;
  if (day) {
    at = time ? atTime(day, time.hours, time.minutes) : atTime(day, defaultHour, 0);
    if (!time && day.getTime() === startOfToday.getTime() && at.getTime() <= now.getTime()) {
      return fail("That time has already passed today. Give a time later today, or say tomorrow.");
    }
  } else {
    // "at 5pm": the next time the clock shows that.
    at = atTime(startOfToday, time!.hours, time!.minutes);
    if (at.getTime() <= now.getTime()) at.setDate(at.getDate() + 1);
  }
  if (at.getTime() <= now.getTime()) return fail("That time has already passed. Choose one in the future.");
  return { ok: true, at, note };
}
