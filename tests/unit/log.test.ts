import { describe, expect, it } from "vitest";
import { formatLine, logFormat, redact, requestLogging, safePath } from "@server/lib/log";

const at = new Date("2026-12-05T10:15:02.123Z");

describe("structured logging", () => {
  it("writes one JSON object with time, level, service and message", () => {
    const line = JSON.parse(formatLine("warn", ["slow thing happened"], "web", at));
    expect(line).toEqual({ time: "2026-12-05T10:15:02.123Z", level: "warn", service: "web", msg: "slow thing happened" });
  });

  it("reads a leading [tag] as the component, and formats printf-style arguments like console does", () => {
    const line = JSON.parse(formatLine("error", ["[ws] socket error: %s (%d)", "reset", 3], "ws", at));
    expect(line).toMatchObject({ component: "ws", msg: "[ws] socket error: reset (3)", service: "ws" });
  });

  it("keeps an Error as a structured field, with a short stack, and adds fields", () => {
    const line = JSON.parse(formatLine("error", ["[api]", new Error("boom")], "web", at, { requestId: "abc" }));
    expect(line.err).toMatchObject({ name: "Error", message: "boom" });
    expect(line.err.stack.split("\n").length).toBeLessThanOrEqual(6);
    expect(line.requestId).toBe("abc");
  });

  it("is always a single line, even for messages with newlines", () => {
    expect(formatLine("info", ["a\nb\nc"], "web", at).includes("\n")).toBe(false);
  });

  it("masks passwords in connection strings, bearer tokens, hlx_ tokens and session cookies", () => {
    expect(redact("connect postgresql://helix:s3cr3t-pass@db:5432/helix failed")).toBe("connect postgresql://helix:***@db:5432/helix failed");
    expect(redact("redis://:onlypass@r:6379")).not.toContain("onlypass");
    expect(redact("Authorization: Bearer abcdefghijklmnop123456")).toBe("Authorization: Bearer ***");
    expect(redact("token hlx_bot_AbCdEfGhIjKlMnOpQrStUv in url")).toBe("token hlx_*** in url");
    expect(redact("cookie helix_session=abc123DEF456; Path=/")).toBe("cookie helix_session=***; Path=/");
    const line = formatLine("error", [new Error("failed postgresql://u:topsecret@h/db")], "web", at);
    expect(line).not.toContain("topsecret");
  });

  it("never logs the secret in a webhook or invite path, nor the query string", () => {
    expect(safePath("https://x.example/api/v1/hooks/Zk3-secretsecretsecret?token=1")).toBe("/api/v1/hooks/:secret");
    expect(safePath("https://x.example/api/v1/join/inviteToken123456789")).toBe("/api/v1/join/:secret");
    expect(safePath("https://x.example/api/v1/channels/c_1/messages?cursor=abc&q=private")).toBe("/api/v1/channels/c_1/messages");
    expect(safePath("/api/v1/x/hlx_bot_AbCdEfGhIjKlMn")).toBe("/api/v1/x/:secret");
  });

  it("chooses its format from the environment: JSON in production, text otherwise, overridable", () => {
    expect(logFormat({ NODE_ENV: "production" } as NodeJS.ProcessEnv)).toBe("json");
    expect(logFormat({ NODE_ENV: "development" } as NodeJS.ProcessEnv)).toBe("text");
    expect(logFormat({ NODE_ENV: "production", LOG_FORMAT: "text" } as NodeJS.ProcessEnv)).toBe("text");
    expect(logFormat({ NODE_ENV: "development", LOG_FORMAT: "json" } as NodeJS.ProcessEnv)).toBe("json");
    expect(requestLogging({} as unknown as NodeJS.ProcessEnv)).toBe("errors");
    expect(requestLogging({ LOG_REQUESTS: "all" } as unknown as NodeJS.ProcessEnv)).toBe("all");
    expect(requestLogging({ LOG_REQUESTS: "nonsense" } as unknown as NodeJS.ProcessEnv)).toBe("errors");
  });
});
