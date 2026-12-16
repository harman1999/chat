import { describe, expect, it } from "vitest";
import { appOrigin, isInApp, mayGrant, mayOpenExternally, webPreferences } from "../../desktop/policy.mjs";

describe("desktop policy", () => {
  it("accepts https servers and a local test server, and nothing else", () => {
    expect(appOrigin("https://chat.example.com/path?x=1")).toBe("https://chat.example.com");
    expect(appOrigin("http://localhost:3000")).toBe("http://localhost:3000");
    for (const bad of ["http://chat.example.com", "file:///etc/passwd", "javascript:alert(1)", "https://u:p@chat.example.com", "not a url", "", undefined, 5]) {
      expect(appOrigin(bad), String(bad)).toBeNull();
    }
  });

  it("keeps only its own origin inside the window", () => {
    const origin = "https://chat.example.com";
    expect(isInApp("https://chat.example.com/workspace", origin)).toBe(true);
    expect(isInApp("https://chat.example.com.evil.test/", origin)).toBe(false);
    expect(isInApp("http://chat.example.com/", origin)).toBe(false);
    expect(isInApp("https://other.example.com/", origin)).toBe(false);
    expect(isInApp("garbage", origin)).toBe(false);
  });

  it("hands only web and mail links to the system", () => {
    expect(mayOpenExternally("https://example.com")).toBe(true);
    expect(mayOpenExternally("mailto:a@example.com")).toBe(true);
    for (const bad of ["file:///etc/passwd", "javascript:alert(1)", "smb://host/share", "ms-msdt:/x", "data:text/html,x", "nonsense"]) {
      expect(mayOpenExternally(bad), bad).toBe(false);
    }
  });

  it("grants the few permissions the app uses, to its own origin only", () => {
    const origin = "https://chat.example.com";
    expect(mayGrant("media", "https://chat.example.com/workspace", origin)).toBe(true);
    expect(mayGrant("notifications", "https://chat.example.com/", origin)).toBe(true);
    expect(mayGrant("media", "https://evil.test/", origin)).toBe(false);
    for (const other of ["geolocation", "midi", "usb", "hid", "serial", "openExternal", "clipboard-read"]) {
      expect(mayGrant(other, "https://chat.example.com/", origin), other).toBe(false);
    }
  });

  it("runs the page sandboxed with no way into Node", () => {
    expect(webPreferences).toMatchObject({ contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true });
    expect(Object.isFrozen(webPreferences)).toBe(true);
  });
});
