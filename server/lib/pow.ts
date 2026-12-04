import { createHash, randomBytes } from "node:crypto";
import { leadingZeroBits } from "./pow-solve";
import { env } from "../env";
import { clientIpFromHeaders } from "./client-ip";
import { LOGIN_ACCOUNT_RULE, peek, penalise, type RateLimitRule } from "./rate-limit";
import { redis } from "./redis";

/**
 * A self-hosted answer to "is a person typing this?" for sign-in, with no third party
 * and nothing shown to the person (no pictures, no tracking).
 *
 * After a few wrong passwords for an account, or from one address, the next attempt must
 * come with the answer to a small puzzle: find a number that, joined to a random string the
 * server chose, makes a SHA-256 hash start with a given number of zero bits. A browser finds
 * one in about a second; a script trying thousands of passwords has to pay that for every
 * single attempt. It raises the price of guessing; it does not stop a determined attacker
 * with money, which is what the lockout and the two-factor step are for.
 *
 * Each puzzle is random, works once, and lapses after five minutes. Nothing here says
 * whether an address has an account: failures are counted for any address typed.
 */
const TTL_SECONDS = 300;
/** Wrong passwords tolerated before the puzzle starts. */
export const POW_AFTER_FAILURES = 3;

/** Failed sign-ins from one address (bigger than the per-account limit: it spans many accounts). */
/**
 * A network address has to fail this many times before it alone triggers a puzzle. An office
 * of hundreds shares one address and makes typos all day; 3 would put a puzzle in front of
 * everyone. The account's own count still triggers at 3.
 */
export const POW_IP_FAILURES_BEFORE_PUZZLE = 25;
export const POW_IP_RULE: RateLimitRule = { limit: 1_000, windowSeconds: 900, scope: "ip", name: "login:pow-ip", failClosed: true };

export type { PowChallenge } from "./pow-solve";
import type { PowChallenge } from "./pow-solve";

/** More zeros the more wrong guesses there have been. 0 means no puzzle yet. */
export function bitsForFailures(failures: number): number {
  if (failures < POW_AFTER_FAILURES) return 0;
  return Math.min(env.powMinBits + 4, env.powMinBits + Math.floor((failures - POW_AFTER_FAILURES) / 2));
}

/** How many wrong passwords this account (as typed) and this address have had lately. */
async function failuresFor(request: Request, account: string): Promise<number> {
  const accountLeft = (await peek(request, LOGIN_ACCOUNT_RULE, account)).remaining;
  const accountFailures = LOGIN_ACCOUNT_RULE.limit - accountLeft;
  // With no trusted proxy there is no real address, and everyone would share one counter.
  if (!clientIpFromHeaders(request.headers)) return accountFailures;
  const addressFailures = POW_IP_RULE.limit - (await peek(request, POW_IP_RULE)).remaining;
  // Counted as if it started at the same point as an account's: 25 failures from one address
  // is worth 3 on one account.
  const addressEquivalent = addressFailures >= POW_IP_FAILURES_BEFORE_PUZZLE ? addressFailures - (POW_IP_FAILURES_BEFORE_PUZZLE - POW_AFTER_FAILURES) : 0;
  return Math.max(accountFailures, addressEquivalent);
}

/** The puzzle size this attempt must meet; 0 if none. */
export async function difficultyFor(request: Request, account: string): Promise<number> {
  return bitsForFailures(await failuresFor(request, account));
}

/** Counts a wrong password against the address (the account's own count is kept by the lockout). */
export async function recordFailure(request: Request): Promise<void> {
  if (clientIpFromHeaders(request.headers)) await penalise(request, POW_IP_RULE);
}

export async function issue(bits: number): Promise<PowChallenge> {
  const id = randomBytes(16).toString("base64url");
  const prefix = randomBytes(16).toString("base64url");
  await redis.set(`pow:${id}`, JSON.stringify({ prefix, bits }), "EX", TTL_SECONDS);
  return { id, prefix, bits };
}

/**
 * Checks a solution, and spends the puzzle whether or not it was right (so one puzzle is
 * one guess at the answer). `needed` is what this attempt demands now: a puzzle issued when
 * it was easier does not satisfy a harder requirement.
 */
export async function verify(solution: { id: string; nonce: string } | undefined, needed: number): Promise<boolean> {
  if (!solution || solution.id.length > 40 || !/^\d{1,16}$/.test(solution.nonce)) return false;
  const raw = await redis.getdel(`pow:${solution.id}`);
  if (!raw) return false;
  const { prefix, bits } = JSON.parse(raw) as { prefix: string; bits: number };
  if (bits < needed) return false;
  const hash = createHash("sha256").update(`${prefix}:${solution.nonce}`).digest();
  return leadingZeroBits(hash) >= bits;
}

export { leadingZeroBits, solve } from "./pow-solve";
