import { afterAll, describe, expect, it } from "vitest";
import { createFirstWorkspace } from "@server/lib/bootstrap";
import { pool } from "@server/db/client";
import { redis } from "@server/lib/redis";
import { db } from "./helpers";

afterAll(async () => {
  await pool.end();
  await redis.quit();
});

describe("first-run setup", () => {
  it("refuses to run again once a workspace exists — it cannot add a second owner by accident", async () => {
    const before = await db().query(`SELECT count(*) FROM users`);
    const result = await createFirstWorkspace({ workspaceName: "Second", email: "second-owner@test.helix.invalid", fullName: "Second Owner", password: "another-long-password" });
    expect(result).toEqual({ ok: false, reason: "workspace_exists" });
    expect((await db().query(`SELECT count(*) FROM users`)).rows[0].count).toBe(before.rows[0].count);
    expect((await db().query(`SELECT 1 FROM users WHERE email = 'second-owner@test.helix.invalid'`)).rowCount).toBe(0);
  });

  it("checks the email and the password length before anything else", async () => {
    expect(await createFirstWorkspace({ workspaceName: "X", email: "not-an-email", fullName: "A B", password: "a-long-enough-password" })).toMatchObject({ ok: false, reason: "invalid_email" });
    expect(await createFirstWorkspace({ workspaceName: "X", email: "a@b.co", fullName: "A B", password: "short" })).toMatchObject({ ok: false, reason: "password_too_short" });
  });

  describe("what the setup left behind (the test workspace was made by it)", () => {
    it("has the four built-in roles, and the Owner holds every permission", async () => {
      const roles = await db().query(`SELECT id, kind FROM roles WHERE kind IS NOT NULL ORDER BY kind`);
      expect(roles.rows.map((row) => row.kind)).toEqual(["admin", "guest", "member", "owner"]);
      const permissions = (await db().query(`SELECT count(*) FROM permissions`)).rows[0].count;
      const owner = roles.rows.find((row) => row.kind === "owner")!;
      expect((await db().query(`SELECT count(*) FROM role_permissions WHERE role_id = $1`, [owner.id])).rows[0].count).toBe(permissions);
      const member = roles.rows.find((row) => row.kind === "member")!;
      expect(Number((await db().query(`SELECT count(*) FROM role_permissions WHERE role_id = $1`, [member.id])).rows[0].count)).toBeLessThan(Number(permissions));
    });

    it("has one #general channel with the owner in it, set as the default", async () => {
      const channels = await db().query(`SELECT id, name, kind, created_by FROM channels WHERE kind = 'public' AND name = 'general'`);
      expect(channels.rowCount).toBe(1);
      expect(channels.rows[0].created_by).toBeTruthy();
      const members = await db().query(`SELECT 1 FROM channel_members WHERE channel_id = $1`, [channels.rows[0].id]);
      expect(members.rowCount).toBeGreaterThanOrEqual(1);
      const settings = (await db().query(`SELECT settings FROM workspaces LIMIT 1`)).rows[0].settings;
      expect(settings.defaultChannelIds).toContain(channels.rows[0].id);
    });

    it("keeps the owner's password only as a hash", async () => {
      const row = (await db().query(`SELECT password_hash FROM users WHERE email = 'owner@test.helix.invalid'`)).rows[0];
      expect(row.password_hash).toMatch(/^scrypt\$/);
      expect(row.password_hash).not.toContain("owner-test-password-1");
    });
  });
});
