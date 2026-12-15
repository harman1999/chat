import { createContext, Script } from "node:vm";
import { log } from "./log";
import { audit } from "./audit";
import { query } from "../db/client";

export type DlpAction = "block" | "flag";

export interface DlpRule {
  id: string;
  name: string;
  builtin: string | null;
  pattern: string | null;
  action: DlpAction;
  enabled: boolean;
}

/** Whether a digit string passes the Luhn check — what separates a card number from any long number. */
export function luhn(digits: string): boolean {
  if (digits.length < 13 || digits.length > 19) return false;
  let sum = 0;
  for (let i = 0; i < digits.length; i += 1) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return sum % 10 === 0;
}

/** Detectors a workspace can switch on without writing a pattern. */
export const BUILTINS: Record<string, { label: string; test: (text: string) => boolean }> = {
  credit_card: {
    label: "Payment card numbers",
    test: (text) => (text.match(/\b(?:\d[ -]?){12,18}\d\b/g) ?? []).some((hit) => luhn(hit.replace(/\D/g, ""))),
  },
  us_ssn: {
    label: "US Social Security numbers",
    test: (text) => /\b(?!000|666|9\d\d)\d{3}-(?!00)\d{2}-(?!0000)\d{4}\b/.test(text),
  },
  aws_access_key: { label: "AWS access keys", test: (text) => /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/.test(text) },
  private_key: { label: "Private keys", test: (text) => /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----/.test(text) },
  api_token: {
    label: "API tokens (GitHub, Slack, Google, OpenAI-style)",
    test: (text) => /\b(?:ghp_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{50,}|xox[baprs]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{35}|sk-[A-Za-z0-9]{32,})\b/.test(text),
  },
};

export const MAX_PATTERN_LENGTH = 200;

/**
 * Why a custom pattern is not accepted, or null. Patterns run on every message, so one that can take
 * exponential time would let any member stall the server: nested quantifiers and backreferences, the
 * usual causes, are refused, and the length is capped.
 */
export function patternProblem(pattern: string): string | null {
  if (pattern.length === 0 || pattern.length > MAX_PATTERN_LENGTH) return `A pattern can be up to ${MAX_PATTERN_LENGTH} characters.`;
  try {
    new RegExp(pattern, "i");
  } catch {
    return "That is not a valid pattern.";
  }
  if (/\\[1-9]|\\k</.test(pattern)) return "Backreferences are not allowed in patterns.";
  if (/\((?:[^()\\]|\\.)*[+*}](?:[^()\\]|\\.)*\)\s*[+*{]/.test(pattern)) return "Nested repetition such as (a+)+ is not allowed; it can make sending messages very slow.";
  if (/\((?:[^()\\]|\\.)*\|(?:[^()\\]|\\.)*\)\s*(?:[+*]|\{\d*,\})/.test(pattern)) return "Alternation inside an unbounded repeated group, such as (a|b)+, is not allowed; it can make sending messages very slow.";
  return null;
}

/**
 * Runs a custom pattern with a time limit. The save-time check refuses the usual causes of catastrophic backtracking, but
 * no check catches them all (`((a+))+$` and `(a|a)*$` pass it), and a pattern runs on every message in a process that serves
 * everyone, so the run itself is cut off: after 100 ms it counts as no match and is logged. (Node's vm timeout interrupts
 * a running regular expression; a plain `RegExp.test` cannot be stopped.)
 *
 * A pattern that runs out of time counts as a MATCH, not as no match: otherwise anyone could write text that makes an
 * administrator's blocking rule time out, and send what it guards in the same message. (The rule's name then shows as the
 * reason; the log says why.)
 */
const patternContext = createContext({ re: null as RegExp | null, text: "" });
const patternScript = new Script("re.test(text)");
function runPattern(pattern: string, text: string, timeoutMs: number): "match" | "no" | "timeout" {
  try {
    Object.assign(patternContext, { re: new RegExp(pattern, "i"), text });
    return patternScript.runInContext(patternContext, { timeout: timeoutMs }) === true ? "match" : "no";
  } catch (error) {
    if ((error as { code?: string }).code === "ERR_SCRIPT_EXECUTION_TIMEOUT") {
      log.warn("[dlp] a custom pattern took too long: treated as a match", { pattern: pattern.slice(0, 80) });
      return "timeout";
    }
    return "no"; // not a valid pattern: it never matches
  } finally {
    Object.assign(patternContext, { re: null, text: "" });
  }
}

export function testPattern(pattern: string, text: string, timeoutMs = 100): boolean {
  return runPattern(pattern, text, timeoutMs) !== "no";
}

/** The names of the rules `text` trips, strongest action first. Never returns what matched. */
export function scan(rules: DlpRule[], text: string): { block: string[]; flag: string[] } {
  const hits = { block: [] as string[], flag: [] as string[] };
  // Once a custom pattern has run out of time, more of the same kind are not run (each could cost as much again, and a workspace may
  // have many). A BLOCKING rule that stalls blocks the message, so the rest (which cannot change that) are skipped: those that block
  // count as tripped. A FLAGGING rule that stalls only flags; the remaining flagging rules are skipped, but blocking rules still run
  // normally (one slow flag-only pattern must not block everyone's long messages).
  let stalledBlock = false;
  let stalledFlag = false;
  for (const rule of rules) {
    if (!rule.enabled) continue;
    let matched = false;
    if (rule.builtin) matched = BUILTINS[rule.builtin]?.test(text) ?? false;
    else if (rule.pattern) {
      if (stalledBlock) matched = rule.action === "block";
      else if (stalledFlag && rule.action === "flag") matched = false;
      else {
        const result = runPattern(rule.pattern, text, 100);
        if (result === "timeout") { if (rule.action === "block") stalledBlock = true; else stalledFlag = true; }
        matched = result !== "no";
      }
    }
    if (matched) hits[rule.action].push(rule.name);
  }
  return hits;
}

export async function activeRules(workspaceId: string): Promise<DlpRule[]> {
  return query<DlpRule>(
    `SELECT id, name, builtin, pattern, action, enabled FROM dlp_rules WHERE workspace_id = $1 AND enabled ORDER BY created_at`,
    [workspaceId],
  );
}

export interface DlpVerdict {
  blocked: string[];
  flagged: string[];
}

/** Checks outgoing text against the workspace's rules. */
export async function checkText(workspaceId: string, text: string): Promise<DlpVerdict> {
  const rules = await activeRules(workspaceId);
  if (rules.length === 0) return { blocked: [], flagged: [] };
  const hits = scan(rules, text);
  return { blocked: hits.block, flagged: hits.flag };
}

/**
 * The sensitive-data rules that apply to text going into a channel: the poster's workspace's, and — for a channel shared
 * with another workspace — the owning workspace's too, so a partner cannot put into the host's channel what the host's
 * rules refuse. Blocks and flags from both are merged.
 */
export async function checkTextForChannel(posterWorkspaceId: string, channelWorkspaceId: string | null, text: string): Promise<DlpVerdict> {
  const own = await checkText(posterWorkspaceId, text);
  if (!channelWorkspaceId || channelWorkspaceId === posterWorkspaceId) return own;
  const host = await checkText(channelWorkspaceId, text);
  return { blocked: [...new Set([...own.blocked, ...host.blocked])], flagged: [...new Set([...own.flagged, ...host.flagged])] };
}

export const dlpBlockedMessage = (names: string[]) =>
  `This message was not sent because it appears to contain sensitive data (${names.join(", ")}). Remove it and try again.`;

/** Records that a message that went through tripped a flag-only rule. The text itself is never logged. */
export async function recordFlag(actorId: string, messageId: string, names: string[]): Promise<void> {
  await audit({ actorId, action: "dlp.flagged", category: "system", severity: "warning", target: `message ${messageId}: ${names.join(", ")}` });
}
