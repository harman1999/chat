import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { api, Client, createUser, db, owner, signIn, type TestUser } from "./helpers";

describe("who may do what", () => {
  const roleIds: Record<string, string> = {};
  let boss: Client;
  let admin: Client;
  let adminUser: TestUser;
  let member: Client;
  let memberUser: TestUser;
  let ownerId: string;

  beforeAll(async () => {
    boss = await owner();
    for (const role of (await boss.get("/admin/roles")).data as { id: string; kind: string | null }[]) {
      if (role.kind) roleIds[role.kind] = role.id;
    }
    adminUser = await createUser("admin");
    admin = await adminUser.signIn();
    memberUser = await createUser("member");
    member = await memberUser.signIn();
    ownerId = ((await boss.get("/admin/users")).data as { id: string; email: string }[]).find((row) => row.email === "owner@test.helix.invalid")!.id;
  });

  describe("without signing in", () => {
    it.each([
      ["GET", "/auth/me"], ["GET", "/users"], ["GET", "/users/me/sessions"], ["GET", "/users/me/two-factor"],
      ["GET", "/admin/users"], ["GET", "/admin/settings"], ["GET", "/admin/audit-log"], ["GET", "/admin/roles"],
      ["GET", "/admin/metrics"], ["PUT", "/users/me/password"], ["POST", "/admin/users"], ["GET", "/channels/some-channel-id"], ["GET", "/channels/some-channel-id/messages"],
      ["POST", "/files/upload-ticket"], ["GET", "/search?q=x"], ["GET", "/notifications"],
    ])("refuses %s %s", async (method, path) => {
      expect((await api(method, path)).status).toBe(401);
    });
  });

  describe("an ordinary member", () => {
    it.each(["/admin/users", "/admin/settings", "/admin/audit-log", "/admin/roles", "/admin/permissions", "/admin/sso"])(
      "cannot read %s",
      async (path) => {
        expect((await member.get(path)).status).toBe(403);
      },
    );

    it("cannot create accounts, change roles or deactivate people", async () => {
      const other = await createUser("member");
      expect((await member.post("/admin/users", { email: "x@test.helix.invalid", fullName: "X", password: "long-enough-password" })).status).toBe(403);
      expect((await member.put(`/admin/users/${other.id}/role`, { roleId: roleIds.admin })).status).toBe(403);
      expect((await member.put(`/admin/users/${memberUser.id}/role`, { roleId: roleIds.owner })).status).toBe(403);
      expect((await member.put(`/admin/users/${other.id}/status`, { status: "deactivated" })).status).toBe(403);
      expect((await member.post(`/admin/users/${other.id}/password`)).status).toBe(403);
    });

    it("cannot change workspace settings", async () => {
      expect((await member.patch("/admin/settings", { allowPublicInvites: true })).status).toBe(403);
    });
  });

  describe("an administrator cannot take over the workspace", () => {
    it("cannot make themselves, or anyone, the Owner", async () => {
      expect((await admin.put(`/admin/users/${adminUser.id}/role`, { roleId: roleIds.owner })).status).toBe(403);
      expect((await admin.put(`/admin/users/${memberUser.id}/role`, { roleId: roleIds.owner })).status).toBe(403);
      expect((await admin.put(`/admin/users/${memberUser.id}/role`, { roleId: roleIds.admin })).status).toBe(403); // not even their own level
    });

    it("cannot create an Owner or another administrator", async () => {
      for (const kind of ["owner", "admin"]) {
        const reply = await admin.post("/admin/users", {
          email: `escalate-${kind}@test.helix.invalid`, fullName: "Escalation", password: "long-enough-password", roleId: roleIds[kind],
        });
        expect(reply.status).toBe(403);
      }
      const gone = await db().query(`SELECT 1 FROM users WHERE email LIKE 'escalate-%@test.helix.invalid'`);
      expect(gone.rowCount).toBe(0);
    });

    it("cannot act on the Owner: status, password, two-factor, unlock", async () => {
      expect((await admin.put(`/admin/users/${ownerId}/status`, { status: "deactivated" })).status).toBe(403);
      expect((await admin.post(`/admin/users/${ownerId}/password`)).status).toBe(403);
      expect((await admin.delete(`/admin/users/${ownerId}/two-factor`)).status).toBe(403);
      expect((await admin.post(`/admin/users/${ownerId}/unlock`)).status).toBe(403);
      expect((await boss.get("/auth/me")).status).toBe(200); // and the owner is untouched
    });

    it("cannot act on another administrator", async () => {
      const peer = await createUser("admin");
      expect((await admin.put(`/admin/users/${peer.id}/status`, { status: "deactivated" })).status).toBe(403);
      expect((await admin.post(`/admin/users/${peer.id}/password`)).status).toBe(403);
    });

    it("can still manage ordinary members", async () => {
      const target = await createUser("member");
      expect((await admin.put(`/admin/users/${target.id}/status`, { status: "deactivated" })).status).toBe(204);
      expect((await admin.put(`/admin/users/${target.id}/status`, { status: "active" })).status).toBe(204);
      const made = await admin.post("/admin/users", {
        email: `made-by-admin-${Date.now()}@test.helix.invalid`, fullName: "Made By Admin", password: "long-enough-password", roleId: roleIds.member,
      });
      expect(made.status).toBe(201);
      await db().query(`DELETE FROM users WHERE id = $1`, [made.data.id]);
    });

    it("cannot deactivate themselves", async () => {
      expect((await admin.put(`/admin/users/${adminUser.id}/status`, { status: "deactivated" })).status).toBe(400);
    });
  });

  describe("the Owner", () => {
    it("can assign any role, including to an administrator", async () => {
      const target = await createUser("member");
      expect((await boss.put(`/admin/users/${target.id}/role`, { roleId: roleIds.admin })).status).toBe(204);
      expect((await boss.put(`/admin/users/${target.id}/role`, { roleId: roleIds.member })).status).toBe(204);
    });
  });

  describe("another workspace", () => {
    let otherSlug = "";
    let otherWorkspaceId = "";
    let aUserId = "";

    beforeAll(async () => {
      const { workspacesRepo } = await import("../../server/repo/workspaces");
      const made = await workspacesRepo.create({ name: `Other ${Date.now()}`, creatorId: ownerId });
      otherSlug = made.slug;
      otherWorkspaceId = made.workspaceId;
      aUserId = memberUser.id;
    });
    afterAll(async () => {
      // Two workspaces make the owner's address ambiguous at sign-in; leave none behind.
      if (otherWorkspaceId) await db().query(`DELETE FROM workspaces WHERE id = $1`, [otherWorkspaceId]);
    });

    it("keeps its people to itself: an owner there sees none of ours and cannot touch them", async () => {
      const there = await signIn("owner@test.helix.invalid", "owner-test-password-1", { workspace: otherSlug });
      const people = (await there.get("/admin/users")).data as { id: string }[];
      expect(people.length).toBe(1);
      expect(people.some((person) => person.id === aUserId)).toBe(false);

      expect((await there.put(`/admin/users/${aUserId}/status`, { status: "deactivated" })).status).toBe(404);
      expect((await there.put(`/admin/users/${aUserId}/role`, { roleId: roleIds.owner })).status).toBeGreaterThanOrEqual(400);
      expect((await there.post(`/admin/users/${aUserId}/unlock`)).status).toBe(404);
      expect((await signIn(memberUser.email, memberUser.password, {}, memberUser.ip)).userId).toBe(aUserId); // still active, still ours
    });

    it("keeps its channels private from ours", async () => {
      const there = await signIn("owner@test.helix.invalid", "owner-test-password-1", { workspace: otherSlug });
      // Public channels of ours: the owner of ours can always see those (private ones and direct messages made by other tests
      // are not visible even to them, which would make the first check below depend on which row comes first).
      const ours = (await db().query(`SELECT id FROM channels WHERE workspace_id <> $1 AND kind = 'public' ORDER BY created_at`, [otherWorkspaceId])).rows as { id: string }[];
      expect(ours.length).toBeGreaterThan(0);
      // the owner of the other workspace is not a member of any of them
      expect((await boss.get(`/channels/${ours[0].id}`)).status).toBe(200);
      for (const channel of ours) {
        const reply = await there.get(`/channels/${channel.id}`);
        expect([403, 404]).toContain(reply.status);
        expect((await there.get(`/channels/${channel.id}/messages`)).status).toBeGreaterThanOrEqual(400);
      }
    });

    it("asks which workspace when an address has accounts in both, and only after the password is right", async () => {
      const wrong = await api("POST", "/auth/login", { body: { email: "owner@test.helix.invalid", password: "wrong-password-xxx" } });
      expect(wrong.status).toBe(401);
      expect(JSON.stringify(wrong.data)).not.toMatch(/workspace/i);
      const right = await api("POST", "/auth/login", { body: { email: "owner@test.helix.invalid", password: "owner-test-password-1" } });
      expect(right.status).toBe(409);
      expect(right.data.code).toBe("choose_workspace");
      expect(right.cookie).toBe("");
    });
  });
});
