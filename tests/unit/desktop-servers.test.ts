import { describe, expect, it } from "vitest";
import { addServer, MAX_SERVERS, parseServers, removeServer, serverLabel, startingServer, windowTitle } from "../../desktop/servers.mjs";

describe("desktop server list", () => {
  it("adds an address as its origin, once, and refuses what the single-server app refused", () => {
    const first = addServer([], " https://chat.acme.com/some/path?x=1 ");
    expect(first).toEqual({ ok: true, origin: "https://chat.acme.com", servers: ["https://chat.acme.com"] });
    expect(addServer(first.servers!, "https://chat.acme.com")).toMatchObject({ ok: false, reason: "duplicate" });
    expect(addServer(first.servers!, "https://other.example.org")).toMatchObject({ ok: true, servers: ["https://chat.acme.com", "https://other.example.org"] });
    for (const bad of ["http://chat.acme.com", "file:///etc/passwd", "javascript:alert(1)", "https://u:p@chat.acme.com", "nope", "", undefined, 7]) {
      expect(addServer([], bad as never), String(bad)).toMatchObject({ ok: false, reason: "invalid" });
    }
    expect(addServer([], "http://localhost:3000")).toMatchObject({ ok: true });
  });

  it("holds at most MAX_SERVERS", () => {
    const many = Array.from({ length: MAX_SERVERS }, (_, i) => `https://s${i}.example.com`);
    expect(addServer(many, "https://one-more.example.com")).toMatchObject({ ok: false, reason: "full" });
  });

  it("reads a stored list defensively: only usable, distinct addresses survive, and last must be in the list", () => {
    const stored = { servers: ["https://a.example.com", { url: "https://b.example.com/x" }, "http://insecure.example.com", "https://a.example.com", 5, null, { url: "javascript:1" }], last: "https://b.example.com" };
    expect(parseServers(stored)).toEqual({ servers: ["https://a.example.com", "https://b.example.com"], last: "https://b.example.com" });
    expect(parseServers({ servers: ["https://a.example.com"], last: "https://gone.example.com" }).last).toBeNull();
    for (const junk of ["{not json", "null", "[]", 12, undefined, { servers: "x" }]) expect(parseServers(junk as never), String(junk)).toEqual({ servers: [], last: null });
    expect(parseServers(JSON.stringify(stored)).servers).toHaveLength(2);
  });

  it("removes a server", () => {
    expect(removeServer(["https://a.example.com", "https://b.example.com"], "https://a.example.com")).toEqual(["https://b.example.com"]);
  });

  it("starts with the address given on purpose, then the last one used, then the built one, then the first", () => {
    const servers = ["https://a.example.com", "https://b.example.com"];
    expect(startingServer({ servers, last: "https://b.example.com", explicit: "https://c.example.com", built: "https://a.example.com" })).toBe("https://c.example.com");
    expect(startingServer({ servers, last: "https://b.example.com", explicit: undefined, built: "https://a.example.com" })).toBe("https://b.example.com");
    expect(startingServer({ servers, last: null, explicit: undefined, built: "https://built.example.com" })).toBe("https://built.example.com");
    expect(startingServer({ servers, last: null, explicit: undefined, built: undefined })).toBe("https://a.example.com");
    expect(startingServer({ servers: [], last: null, explicit: undefined, built: undefined })).toBeNull();
    // an explicit address that is not acceptable is ignored, not trusted
    expect(startingServer({ servers, last: null, explicit: "http://evil.example.com", built: undefined })).toBe("https://a.example.com");
  });

  it("labels a server by its host and puts it in the window title, so windows are told apart", () => {
    expect(serverLabel("https://chat.acme.com")).toBe("chat.acme.com");
    expect(serverLabel("http://localhost:3000")).toBe("localhost:3000");
    expect(windowTitle("(3) Helix", "https://chat.acme.com")).toBe("(3) Helix — chat.acme.com");
    expect(windowTitle("", "https://chat.acme.com")).toBe("Helix — chat.acme.com");
    expect(windowTitle(undefined, "https://chat.acme.com")).toBe("Helix — chat.acme.com");
  });
});
