import { format } from "node:util";

/**
 * Structured logging.
 *
 * In production every line the server writes is one JSON object, so a log collector
 * (Loki, Datadog, CloudWatch, `docker logs | jq`) can filter on level, component and request
 * without regexes:
 *
 *   {"time":"2026-12-05T10:15:02.123Z","level":"warn","service":"web","component":"ratelimit",
 *    "msg":"[ratelimit] Redis unavailable — …"}
 *
 * Existing `console.*` calls keep working: `installJsonConsole()` redirects them through the
 * same formatter, reading a leading "[tag]" as the component. Code that wants fields uses
 * `log.info("message", { … })`. Development keeps the plain, readable console.
 *
 * Settings: LOG_FORMAT (json | text; json in production), LOG_LEVEL (debug | info | warn |
 * error; info), LOG_REQUESTS (off | errors | all; errors = server errors, 429s, 503s and slow
 * requests). Nothing secret is written: connection-string passwords, bearer tokens, session
 * cookies and `hlx_…` tokens are masked, and request paths never include webhook or invite tokens.
 */
export type Level = "debug" | "info" | "warn" | "error";
const ORDER: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };

export function logFormat(env: NodeJS.ProcessEnv = process.env): "json" | "text" {
  const choice = (env.LOG_FORMAT ?? "").toLowerCase();
  if (choice === "json" || choice === "text") return choice;
  return env.NODE_ENV === "production" ? "json" : "text";
}
const minimumLevel = (env: NodeJS.ProcessEnv = process.env): Level => {
  const choice = (env.LOG_LEVEL ?? "").toLowerCase();
  return choice in ORDER ? (choice as Level) : "info";
};
export const requestLogging = (env: NodeJS.ProcessEnv = process.env): "off" | "errors" | "all" => {
  const choice = (env.LOG_REQUESTS ?? "").toLowerCase();
  return choice === "off" || choice === "all" ? choice : "errors";
};

/** Masks things that must never reach a log file. */
export function redact(text: string): string {
  return text
    .replace(/(\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]*:)[^\s@/]+@/gi, "$1***@") // user:password@host
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, "$1 ***")
    .replace(/\bhlx_[a-z]+_[A-Za-z0-9_-]{10,}/g, "hlx_***")
    .replace(/(helix_(?:session|sso|saml)=)[^;\s"']+/g, "$1***");
}

/** The path of a request URL, without the query, and without the secret in webhook and invite paths. */
export function safePath(url: string): string {
  let path: string;
  try {
    path = new URL(url, "http://x").pathname;
  } catch {
    return "?";
  }
  const parts = path.split("/");
  return parts
    .map((part, index) => (/^(hooks|join)$/.test(parts[index - 1] ?? "") || part.startsWith("hlx_") ? ":secret" : part))
    .join("/")
    .slice(0, 200);
}

function errorFields(error: Error): { name: string; message: string; stack?: string } {
  return { name: error.name, message: redact(error.message), stack: error.stack ? redact(error.stack.split("\n").slice(0, 6).join("\n")) : undefined };
}

/** One log line as JSON. Pure, so it can be tested. */
export function formatLine(level: Level, args: unknown[], service: string, now = new Date(), fields: Record<string, unknown> = {}): string {
  const error = args.find((arg): arg is Error => arg instanceof Error);
  const text = redact(format(...args.map((arg) => (arg instanceof Error ? arg.message : arg))));
  const component = /^\[([a-z0-9._-]+)\]/i.exec(text)?.[1];
  const line: Record<string, unknown> = { time: now.toISOString(), level, service, ...(component ? { component } : {}), msg: text, ...fields };
  if (error) line.err = errorFields(error);
  try {
    return JSON.stringify(line);
  } catch {
    return JSON.stringify({ time: line.time, level, service, msg: text, note: "fields could not be serialised" });
  }
}

/** Shared through the environment: Next loads this module once per route bundle, so a variable would differ between copies. */
const serviceName = () => process.env.HELIX_LOG_SERVICE ?? "app";

function write(level: Level, args: unknown[], fields?: Record<string, unknown>): void {
  if (ORDER[level] < ORDER[minimumLevel()]) return;
  const out = level === "error" || level === "warn" ? process.stderr : process.stdout;
  out.write(`${formatLine(level, args, serviceName(), new Date(), fields)}\n`);
}

/** Logs with fields. Always JSON in production; plain text in development. */
export const log = {
  debug: (message: string, fields?: Record<string, unknown>) => emit("debug", message, fields),
  info: (message: string, fields?: Record<string, unknown>) => emit("info", message, fields),
  warn: (message: string, fields?: Record<string, unknown>) => emit("warn", message, fields),
  error: (message: string, fields?: Record<string, unknown>) => emit("error", message, fields),
};

function emit(level: Level, message: string, fields?: Record<string, unknown>): void {
  if (logFormat() === "json") return write(level, [message], fields);
  if (ORDER[level] < ORDER[minimumLevel()]) return;
  const method = level === "error" ? console.error : level === "warn" ? console.warn : console.log;
  method(fields && Object.keys(fields).length ? `${message} ${JSON.stringify(fields)}` : message);
}

let installed = false;
/**
 * Sends everything written with `console.*` through the JSON formatter (production, or
 * LOG_FORMAT=json). Call once, first thing in a long-running process.
 */
export function installJsonConsole(name: string): void {
  process.env.HELIX_LOG_SERVICE = name;
  if (installed || logFormat() !== "json") return;
  installed = true;
  console.log = (...args: unknown[]) => write("info", args);
  console.info = (...args: unknown[]) => write("info", args);
  console.debug = (...args: unknown[]) => write("debug", args);
  console.warn = (...args: unknown[]) => write("warn", args);
  console.error = (...args: unknown[]) => write("error", args);
}
