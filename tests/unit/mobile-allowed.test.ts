import { describe, expect, it } from "vitest";
import { allowsAnything, hostAllowed, parseAllowed } from "../../mobile/allowed.mjs";
import { multiServerConfig } from "../../mobile/config.mjs";

describe("mobile allowed servers", () => {
  it("reads a list of hosts and *.domain patterns, and names what is wrong", () => {
    expect(parseAllowed("*.Acme.com, chat.other.org  chat.other.org localhost:3000")).toEqual({ patterns: ["*.acme.com", "chat.other.org", "localhost:3000"] });
    expect(parseAllowed("*")).toEqual({ patterns: ["*"] });
    for (const bad of ["", "   ", "https://chat.acme.com", "chat.acme.com/path", "acme", "*.com.", "*acme.com", "a b.c", "-x.acme.com", "*.*.acme.com", "chat.acme.com:99999x"]) {
      expect(parseAllowed(bad).error, bad).toBeTruthy();
    }
  });

  it("matches a host exactly, or as a subdomain of a *.domain pattern, and nothing else", () => {
    const patterns = ["*.acme.com", "chat.other.org", "localhost:3000"];
    for (const ok of ["chat.acme.com", "a.b.acme.com", "CHAT.ACME.COM", "chat.other.org", "localhost:3000"]) expect(hostAllowed(patterns, ok), ok).toBe(true);
    for (const no of ["acme.com", "evilacme.com", "chat.acme.com.evil.com", "other.org", "x.chat.other.org", "localhost:3001", "localhost", "", undefined]) expect(hostAllowed(patterns, no as never), String(no)).toBe(false);
    expect(hostAllowed(["*"], "anything.example.net")).toBe(true);
    expect(allowsAnything(["*"])).toBe(true);
    expect(allowsAnything(patterns)).toBe(false);
  });

  it("builds a multi-server config: nothing fixed, navigation limited to the list, the launcher marked", () => {
    const config = multiServerConfig(["*.acme.com", "chat.other.org"]);
    expect(config.server).toEqual({ allowNavigation: ["*.acme.com", "chat.other.org"], cleartext: false });
    expect(config.server).not.toHaveProperty("url");
    expect(config.appendUserAgent).toBe("HelixLauncher/1");
    expect(config.android.allowMixedContent).toBe(false);
    expect(config.android.webContentsDebuggingEnabled).toBe(false);
    expect(multiServerConfig(["localhost:3000"]).server.cleartext).toBe(true);
  });
});
