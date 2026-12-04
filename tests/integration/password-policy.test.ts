import { describe, expect, it } from "vitest";
import { api, clearPasswordLimits, createUser, newIp, owner } from "./helpers";

const WEAK = ["Password123456!", "qwertyuiop1234", "Welcome2024!!!!", "123456789012"];

describe("weak passwords are refused wherever a password is set", () => {
  it("when a person changes their own", async () => {
    await clearPasswordLimits(); // this route allows 5 password checks per 5 minutes per session
    const person = await createUser("member");
    const client = await person.signIn();
    for (const newPassword of WEAK.slice(0, 3)) {
      const reply = await client.put("/users/me/password", { currentPassword: person.password, newPassword });
      expect(reply.status, newPassword).toBe(422);
      expect(reply.data.code).toBe("weak_password");
      expect(reply.data.message.length).toBeGreaterThan(20);
    }
    // Nothing was changed by the refusals.
    expect((await api("POST", "/auth/login", { body: { email: person.email, password: person.password }, ip: person.ip })).status).toBe(200);
    // A name-and-address password is refused too, and a good one accepted.
    const personal = await client.put("/users/me/password", { currentPassword: person.password, newPassword: `${person.email.split("@")[0]}-2024!` });
    expect(personal.status).toBe(422);
    expect((await client.put("/users/me/password", { currentPassword: person.password, newPassword: "tangerine-harbour-quietly-7" })).status).toBe(204);
  });

  it("when an administrator creates an account", async () => {
    const boss = await owner();
    const roles = (await boss.get("/admin/roles")).data as { id: string; kind: string | null }[];
    const roleId = roles.find((role) => role.kind === "member")!.id;
    const email = `weak-${Date.now()}@test.helix.invalid`;
    for (const password of WEAK) {
      const reply = await boss.post("/admin/users", { email, fullName: "Weak Password", password, roleId });
      expect(reply.status, password).toBe(422);
      expect(reply.data.code).toBe("weak_password");
    }
    const good = await boss.post("/admin/users", { email, fullName: "Strong Password", password: "tangerine-harbour-quietly-7", roleId });
    expect(good.status).toBe(201);
    await boss.delete(`/admin/users/${good.data.id}`).catch(() => undefined);
  });

  it("when someone joins by invite, without using up the invite", async () => {
    const boss = await owner();
    const made = await boss.post("/invites", { maxUses: 1, emails: [] });
    const token = (made.data.token ?? String(made.data.url ?? made.data.link ?? "").split("/").pop()) as string;
    expect(token, JSON.stringify(made.data)).toBeTruthy();
    const email = `joiner-${Date.now()}@test.helix.invalid`;
    const weak = await api("POST", `/join/${token}`, { body: { fullName: "New Joiner", email, password: "Password123456!" }, ip: newIp() });
    expect(weak.status, JSON.stringify(weak.data)).toBe(422);
    expect(weak.data.code).toBe("weak_password");
    // The invite still works with a better password.
    const ok = await api("POST", `/join/${token}`, { body: { fullName: "New Joiner", email, password: "tangerine-harbour-quietly-7" }, ip: newIp() });
    expect(ok.status, JSON.stringify(ok.data)).toBeLessThan(300);
  });
});
