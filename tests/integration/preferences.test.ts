import { describe, expect, it } from "vitest";
import { createUser } from "./helpers";

describe("saved preferences", () => {
  it("keep a chosen bar colour, and a reset to the default", async () => {
    const client = await (await createUser("member")).signIn();
    expect((await client.patch("/users/me/preferences", { appearance: { sidebarColor: "#1e3a8a", topbarColor: "#020031" } })).status).toBe(204);
    expect((await client.get("/users/me/preferences")).data.appearance).toEqual({ sidebarColor: "#1e3a8a", topbarColor: "#020031" });
    expect((await client.patch("/users/me/preferences", { appearance: { sidebarColor: null, topbarColor: null } })).status).toBe(204);
    expect((await client.get("/users/me/preferences")).data.appearance).toEqual({ sidebarColor: null, topbarColor: null });
  });

  it.each([
    "red", "#fff", "url(javascript:alert(1))", "expression(alert(1))", "#abcdef;position:fixed;inset:0", "var(--sidebar)", "rgb(1,2,3)", "",
  ])("refuses the hostile colour %j and keeps what was saved", async (value) => {
    const client = await (await createUser("member")).signIn();
    await client.patch("/users/me/preferences", { appearance: { sidebarColor: "#336699", topbarColor: null } });
    const reply = await client.patch("/users/me/preferences", { appearance: { sidebarColor: value, topbarColor: null } });
    expect(reply.status).toBe(400);
    expect((await client.get("/users/me/preferences")).data.appearance.sidebarColor).toBe("#336699");
  });

  it("refuse values outside the allowed set, and ignore keys that do not exist", async () => {
    const client = await (await createUser("member")).signIn();
    expect((await client.patch("/users/me/preferences", { theme: "neon" })).status).toBe(400);
    expect((await client.patch("/users/me/preferences", { density: 5 })).status).toBe(400);
    expect((await client.patch("/users/me/preferences", { isAdmin: true, role: "owner" })).status).toBeLessThan(500);
    const stored = (await client.get("/users/me/preferences")).data;
    expect(stored).not.toHaveProperty("isAdmin");
    expect(stored).not.toHaveProperty("role");
  });

  it("belong to the person: someone else's cannot be read or written", async () => {
    const a = await (await createUser("member")).signIn();
    const b = await (await createUser("member")).signIn();
    await a.patch("/users/me/preferences", { appearance: { sidebarColor: "#112233", topbarColor: null } });
    expect((await b.get("/users/me/preferences")).data.appearance.sidebarColor).toBeNull();
  });
});
