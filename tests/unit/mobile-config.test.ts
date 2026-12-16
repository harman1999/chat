import { describe, expect, it } from "vitest";
import { capacitorConfig } from "../../mobile/config.mjs";

describe("mobile config", () => {
  it("builds a locked-down config for an https server", () => {
    const config = capacitorConfig("https://chat.example.com/workspace");
    expect(config?.server).toEqual({ url: "https://chat.example.com", allowNavigation: ["chat.example.com"], cleartext: false });
    expect(config?.android.allowMixedContent).toBe(false);
    expect(config?.android.webContentsDebuggingEnabled).toBe(false);
    expect(config?.ios.limitsNavigationsToAppBoundDomains).toBe(true);
  });

  it("allows cleartext only for a local test server", () => {
    expect(capacitorConfig("http://localhost:3000")?.server.cleartext).toBe(true);
    expect(capacitorConfig("https://chat.example.com")?.server.cleartext).toBe(false);
  });

  it("refuses anything else", () => {
    for (const bad of ["http://chat.example.com", "file:///x", "javascript:1", "https://u:p@chat.example.com", "", undefined]) {
      expect(capacitorConfig(bad), String(bad)).toBeNull();
    }
  });
});
