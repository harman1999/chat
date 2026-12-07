import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createUser, db, newIp, owner, request, unique, type Client } from "./helpers";

const SCIM = "/api/v1/scim/v2";
const BULK = "urn:ietf:params:scim:api:messages:2.0:BulkRequest";
const USER = "urn:ietf:params:scim:schemas:core:2.0:User";
const GROUP = "urn:ietf:params:scim:schemas:core:2.0:Group";

let token = "";
let tokenId = "";
const ip = newIp();
const call = (method: string, path: string, body?: unknown, bearer: string | null = token) =>
  request(method, `${SCIM}${path}`, { body, ip, origin: null, headers: bearer ? { authorization: `Bearer ${bearer}` } : {} });
const bulk = (Operations: unknown[], extra: Record<string, unknown> = {}, bearer: string | null = token) => call("POST", "/Bulk", { schemas: [BULK], Operations, ...extra }, bearer);
const slug = () => unique("bk").replace(/[^a-z0-9]/gi, "").toLowerCase();
const userData = (name = slug()) => ({ schemas: [USER], userName: `${name}@example.com`, name: { givenName: "Bulk", familyName: "Person" }, emails: [{ value: `${name}@example.com`, primary: true }] });
const madeGroups: string[] = [];

describe("SCIM bulk", () => {
  let boss: Client;
  beforeAll(async () => {
    boss = await owner();
    const reply = await boss.post("/admin/scim", { label: unique("bulk") });
    expect(reply.status).toBe(201);
    token = reply.data.token;
    tokenId = (await boss.get("/admin/scim")).data.tokens.find((t: { prefix: string }) => token.startsWith(t.prefix))?.id;
  });
  afterAll(async () => {
    if (madeGroups.length) await db().query(`DELETE FROM teams WHERE id = ANY($1)`, [madeGroups]);
    if (tokenId) await boss.delete(`/admin/scim?id=${tokenId}`);
  });

  it("advertises bulk support", async () => {
    const config = (await call("GET", "/ServiceProviderConfig")).data;
    expect(config.bulk).toMatchObject({ supported: true, maxOperations: 100, maxPayloadSize: 1048576 });
  });

  it("needs a token", async () => {
    expect((await bulk([{ method: "POST", path: "/Users", bulkId: "a", data: userData() }], {}, null)).status).toBe(401);
  });

  it("creates a person and a group holding them, using a bulkId reference", async () => {
    const reply = await bulk([
      { method: "POST", path: "/Users", bulkId: "u1", data: userData() },
      { method: "POST", path: "/Groups", bulkId: "g1", data: { schemas: [GROUP], displayName: slug(), members: [{ value: "bulkId:u1" }] } },
    ]);
    expect(reply.status, JSON.stringify(reply.data)).toBe(200);
    const [u, g] = reply.data.Operations;
    expect(u).toMatchObject({ method: "POST", bulkId: "u1", status: "201" });
    expect(g).toMatchObject({ bulkId: "g1", status: "201" });
    const userId = u.location.split("/").pop();
    const groupId = g.location.split("/").pop();
    madeGroups.push(groupId);
    const rows = (await db().query(`SELECT user_id FROM team_members WHERE team_id = $1`, [groupId])).rows;
    expect(rows.map((r) => r.user_id)).toEqual([userId]);
  });

  it("changes and deletes by id in one request", async () => {
    const person = await call("POST", "/Users", userData());
    const id = person.data.id;
    const reply = await bulk([
      { method: "PATCH", path: `/Users/${id}`, data: { schemas: ["urn:ietf:params:scim:api:messages:2.0:PatchOp"], Operations: [{ op: "replace", path: "active", value: false }] } },
      { method: "DELETE", path: `/Users/${id}` },
    ]);
    expect(reply.data.Operations.map((o: { status: string }) => o.status)).toEqual(["200", "204"]);
  });

  it("reports one failure without stopping the rest", async () => {
    const reply = await bulk([
      { method: "POST", path: "/Users", bulkId: "bad", data: { schemas: [USER] } },
      { method: "POST", path: "/Users", bulkId: "good", data: userData() },
    ]);
    const [bad, good] = reply.data.Operations;
    expect(Number(bad.status)).toBeGreaterThanOrEqual(400);
    expect(bad.response.detail).toBeTruthy();
    expect(good.status).toBe("201");
  });

  it("stops after failOnErrors failures", async () => {
    const reply = await bulk([
      { method: "DELETE", path: "/Users/nope-1" },
      { method: "POST", path: "/Users", bulkId: "later", data: userData() },
    ], { failOnErrors: 1 });
    expect(reply.data.Operations).toHaveLength(1);
    expect(reply.data.Operations[0].status).toBe("404");
  });

  it("fails an operation that refers to a bulkId not yet created", async () => {
    const reply = await bulk([{ method: "PUT", path: "/Users/bulkId:ghost", data: userData() }]);
    expect(reply.data.Operations[0].status).toBe("409");
  });

  it("refuses other paths and keeps the owner-protection of single requests", async () => {
    const other = await bulk([{ method: "DELETE", path: "/Admin/1" }]);
    expect(other.data.Operations[0].status).toBe("400");
    const admin = await createUser("admin");
    const reply = await bulk([{ method: "DELETE", path: `/Users/${admin.id}` }]);
    expect(Number(reply.data.Operations[0].status)).toBeGreaterThanOrEqual(400);
    expect((await db().query(`SELECT 1 FROM users WHERE id = $1 AND account_status = 'active'`, [admin.id])).rowCount).toBe(1);
  });

  it("rejects malformed and oversized requests", async () => {
    expect((await call("POST", "/Bulk", { schemas: [BULK] })).status).toBe(400);
    const many = Array.from({ length: 101 }, (_, i) => ({ method: "DELETE", path: `/Users/x${i}` }));
    expect((await bulk(many)).status).toBe(413);
  });
});
