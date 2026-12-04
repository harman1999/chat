import { createHash } from "node:crypto";
import { log } from "./log";

/**
 * Which passwords are refused, beyond the 12-character minimum.
 *
 * The aim is the passwords that fall in the first minutes of any guessing attack, without the
 * composition rules ("one capital, one symbol") that push people to `Password1!`:
 *
 *  1. Always on, offline: a list of the most common password words, read through the usual
 *     substitutions (`P@ssw0rd`), with digits and symbols ignored — so `Password123456!` and
 *     `Welcome2024!!` are refused, `correct-horse-battery-staple-9` is not. Also: a number or
 *     keyboard/alphabet run, one or two characters repeated, and a password built from the
 *     person's own email or name.
 *  2. Optional, online (PASSWORD_BREACH_CHECK=hibp): is the password in a public breach list
 *     (Have I Been Pwned's range service)? Only the first FIVE characters of the password's
 *     SHA-1 leave this server, never the password or the rest of the hash, and the response is
 *     padded so even its size says nothing. If the service cannot be reached the password is
 *     accepted (and a warning logged): a third party's outage must not stop people setting one.
 *     Off by default because it is a call to a third party.
 */

/** Words that make up most weak passwords; letters only, lower case. Not a dictionary of every password. */
const COMMON_BASES = [
  "password", "passwd", "pass", "passphrase", "qwerty", "qwertyuiop", "qwertz", "azerty", "asdf", "asdfgh", "asdfghjkl", "zxcvbn", "zxcvbnm",
  "letmein", "welcome", "admin", "administrator", "root", "login", "logon", "master", "superuser", "sysadmin",
  "iloveyou", "loveyou", "love", "lovely", "sunshine", "princess", "monkey", "dragon", "shadow", "superman", "batman", "spiderman",
  "football", "baseball", "basketball", "soccer", "hockey", "cricket", "starwars", "pokemon", "minecraft",
  "trustno", "freedom", "whatever", "secret", "secure", "security", "changeme", "default", "welcome", "hello", "helloworld", "hunter",
  "test", "testing", "guest", "user", "demo", "sample", "temp", "temporary", "abc", "abcdef", "abcdefg", "abcd",
  "access", "flower", "ninja", "jordan", "michael", "jennifer", "thomas", "charlie", "jessica", "michelle", "ashley", "daniel", "andrew", "joshua", "matthew",
  "buster", "tigger", "cheese", "summer", "winter", "spring", "autumn", "january", "february", "march", "april", "june", "july", "august",
  "september", "october", "november", "december", "monday", "friday", "sunday",
  "computer", "internet", "google", "apple", "microsoft", "linux", "windows", "server", "system", "network",
  "company", "office", "team", "work", "chat", "helix", "slack", "teams", "workspace", "newpassword", "mypassword", "yourpassword",
  "correcthorsebatterystaple",
];
const BASES = [...new Set(COMMON_BASES)].sort((a, b) => b.length - a.length);

const LEET: Record<string, string> = { "0": "o", "1": "i", "3": "e", "4": "a", "5": "s", "7": "t", "@": "a", $: "s", "!": "i", "|": "l", "€": "e" };

/**
 * The letters of a password, with what is added around a word taken off: digits and symbols at the
 * start or end are dropped (`Password123456!` → `password`), and inside a word look-alikes are read
 * as letters (`P@ssw0rd` → `password`); anything else inside is dropped (`helix-chat` → `helixchat`).
 */
function lettersOnly(password: string): string {
  const core = password.toLowerCase().replace(/^[^a-z]+|[^a-z]+$/gi, "");
  return [...core].map((ch) => LEET[ch] ?? ch).filter((ch) => /[a-z]/.test(ch)).join("");
}

/** How many letters are left once as many common words as possible are removed (fewest wins). */
function leftoverLetters(letters: string): number {
  const best = new Array<number>(letters.length + 1).fill(Infinity);
  best[0] = 0;
  for (let i = 0; i < letters.length; i++) {
    if (best[i] === Infinity) continue;
    best[i + 1] = Math.min(best[i + 1], best[i] + 1); // this letter is not part of a known word
    for (const base of BASES) {
      if (letters.startsWith(base, i)) best[i + base.length] = Math.min(best[i + base.length], best[i]);
    }
  }
  return best[letters.length];
}

const RUNS = ["abcdefghijklmnopqrstuvwxyz", "qwertyuiopasdfghjklzxcvbnm", "azertyuiopqsdfghjklmwxcvbn", "01234567890123456789", "98765432109876543210"];

function isRunOrRepeat(password: string): boolean {
  const lower = password.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (lower.length === 0) return true;
  if (new Set(lower).size <= 3) return true; // aaaaaaaaaaaa, 121212121212
  if (/^\d+$/.test(lower) && lower.length < 16) return true; // only digits: dates, phone numbers, counters
  return RUNS.some((run) => run.includes(lower) || run.includes([...lower].reverse().join("")));
}

export type Weakness = "common" | "pattern" | "personal" | "breached";

export interface PasswordContext {
  email?: string;
  name?: string;
}

/** Offline checks only. Null means nothing wrong was found. */
export function weakness(password: string, context: PasswordContext = {}): Weakness | null {
  if (isRunOrRepeat(password)) return "pattern";
  if (leftoverLetters(lettersOnly(password)) <= 2) return "common";

  const lower = password.toLowerCase().replace(/[^a-z0-9]/g, "");
  const parts = [
    ...(context.email ? [context.email.split("@")[0]] : []),
    ...(context.name ? context.name.split(/\s+/) : []),
  ]
    .map((part) => part.toLowerCase().replace(/[^a-z0-9]/g, ""))
    .filter((part) => part.length >= 4);
  // Their own name or address, with at most a little added: the first thing anyone who knows them tries.
  if (parts.some((part) => lower.includes(part) && lower.length - part.length <= 8)) return "personal";
  return null;
}

/** Whether a password is in the Have I Been Pwned lists. `fetchImpl` is replaceable for tests. */
export async function isBreached(password: string, fetchImpl: typeof fetch = fetch): Promise<boolean> {
  const sha1 = createHash("sha1").update(password).digest("hex").toUpperCase();
  const prefix = sha1.slice(0, 5);
  const suffix = sha1.slice(5);
  const response = await fetchImpl(`https://api.pwnedpasswords.com/range/${prefix}`, {
    headers: { "Add-Padding": "true", "User-Agent": "helix-password-check" },
    signal: AbortSignal.timeout(3_000),
  });
  if (!response.ok) throw new Error(`range service answered ${response.status}`);
  for (const line of (await response.text()).split("\n")) {
    const [candidate, count] = line.trim().split(":");
    // Padding lines have a count of 0 and are not real entries.
    if (candidate === suffix && Number(count) > 0) return true;
  }
  return false;
}

export const WEAK_MESSAGES: Record<Weakness, string> = {
  common: "That password is too easy to guess. Use a few unrelated words, or a longer phrase, instead of a common word with numbers added.",
  pattern: "That password is a simple pattern (a run of characters, only digits, or a repeat). Choose something less predictable.",
  personal: "Don't build your password from your name or email address.",
  breached: "That password has appeared in public data breaches, so attackers already try it. Choose a different one.",
};

/** Everything: the offline checks, then (if switched on) the breach lookup. */
export async function checkPassword(password: string, context: PasswordContext = {}, fetchImpl?: typeof fetch): Promise<Weakness | null> {
  const offline = weakness(password, context);
  if (offline) return offline;
  if ((process.env.PASSWORD_BREACH_CHECK ?? "").toLowerCase() === "hibp") {
    try {
      if (await isBreached(password, fetchImpl)) return "breached";
    } catch (error) {
      log.warn("[password] the breach-list check could not be reached; the password was accepted without it", { err: String(error) });
    }
  }
  return null;
}
