import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createUser, db, newIp, owner, request, unique, type Client } from "./helpers";

/** The SCIM attribute mapping: where in the provider's user each field comes from. */

const SCIM = "/api/v1/scim/v2";
const USER = "urn:ietf:params:scim:schemas:core:2.0:User";
const ENTERPRISE = "urn:ietf:params:scim:schemas:extension:enterprise:2.0:User";
const PATCH_OP = "urn:ietf:params:scim:api:messages:2.0:PatchOp";
const DEFAULT = { displayName: "displayName", fullName: "name", title: "title", department: "department", email: "userName" };

let token = "";
let tokenId = "";
const ip = newIp();
const scim = (method: string, path: string, body?: unknown) => request(method, `${SCIM}${path}`, { body, ip, origin: null, headers: { authorization: `Bearer ${token}` } });
const ids: string[] = [];
const email = (label: string) => `${unique(label)}@scim.test.invalid`;
const sample = (userName: string) => ({
  schemas: [USER, ENTERPRISE], userName, displayName: "Ada L.", title: "Engineer",
  name: { givenName: "Ada", familyName: "Lovelace", formatted: "Ada Lovelace" },
  emails: [{ value: `work.${userName}`, type: "work", primary: true }],
  [ENTERPRISE]: { department: "R&D" },
});
async function provision(userName: string) {
  const reply = await scim("POST", "/Users", sample(userName));
  expect(reply.status, JSON.stringify(reply.data)).toBe(201);
  ids.push(reply.data.id);
  return reply.data;
}

describe("SCIM attribute mapping", () => {
  let boss: Client;
  const save = (mapping: Record<string, string>) => boss.put("/admin/scim/mapping", mapping);
  beforeAll(async () => {
    boss = await owner();
    const made = await boss.post("/admin/scim", { label: unique("map") });
    token = made.data.token;
    tokenId = (await boss.get("/admin/scim")).data.tokens.find((t: { prefix: string }) => token.startsWith(t.prefix))?.id;
  });
  afterAll(async () => {
    await save(DEFAULT);
    if (ids.length) await db().query(`DELETE FROM users WHERE id = ANY($1)`, [ids]);
    if (tokenId) await boss.delete(`/admin/scim?id=${tokenId}`);
  });

  it("starts as the standard says, and can be read with its choices", async () => {
    await save(DEFAULT);
    const read = await boss.get("/admin/scim/mapping");
    expect(read.data.mapping).toEqual(DEFAULT);
    expect(read.data.choices.title).toEqual(["title", "ignore"]);
    const person = await provision(email("std"));
    expect(person).toMatchObject({ displayName: "Ada L.", title: "Engineer", name: { formatted: "Ada Lovelace" }, [ENTERPRISE]: { department: "R&D" } });
  });

  it("changes where fields come from for the next request", async () => {
    expect((await save({ ...DEFAULT, displayName: "givenName", fullName: "displayName" })).status).toBe(204);
    const person = await provision(email("map"));
    expect(person.displayName).toBe("Ada");
    expect(person.name.formatted).toBe("Ada L.");
  });

  it("can take the sign-in address from emails", async () => {
    await save({ ...DEFAULT, email: "emails" });
    const userName = email("addr");
    const person = await provision(userName);
    expect(person.userName).toBe(`work.${userName}`);
    // A request with no emails then has no address.
    const none = await scim("POST", "/Users", { schemas: [USER], userName: email("bare"), displayName: "x" });
    expect(none.status).toBe(400);
  });

  it("ignored fields are not set on create and are left alone by a PUT, which would otherwise blank them", async () => {
    await save(DEFAULT);
    const person = await provision(email("keep"));
    await boss.get("/admin/users");
    await db().query(`UPDATE users SET title = 'My own title', department = 'Mine' WHERE id = $1`, [person.id]);
    await save({ ...DEFAULT, title: "ignore", department: "ignore" });
    const put = await scim("PUT", `/Users/${person.id}`, sample(person.userName));
    expect(put.status).toBe(200);
    expect((await db().query(`SELECT title, department FROM users WHERE id = $1`, [person.id])).rows[0]).toEqual({ title: "My own title", department: "Mine" });
    const patch = await scim("PATCH", `/Users/${person.id}`, { schemas: [PATCH_OP], Operations: [{ op: "replace", path: "title", value: "Provider says CEO" }] });
    expect(patch.status).toBe(200);
    expect((await db().query(`SELECT title FROM users WHERE id = $1`, [person.id])).rows[0].title).toBe("My own title");
    // With the default back, the same PUT does blank/replace them again.
    await save(DEFAULT);
    await scim("PUT", `/Users/${person.id}`, sample(person.userName));
    expect((await db().query(`SELECT title, department FROM users WHERE id = $1`, [person.id])).rows[0]).toEqual({ title: "Engineer", department: "R&D" });
  });

  it("previews a sample without writing anything", async () => {
    await save(DEFAULT);
    const before = (await db().query(`SELECT count(*)::int AS n FROM users`)).rows[0].n;
    const saved = await boss.post("/admin/scim/mapping/preview", { user: sample("pre@view.test") });
    expect(saved.data.fields).toEqual({ email: "pre@view.test", fullName: "Ada Lovelace", displayName: "Ada L.", title: "Engineer", department: "R&D" });
    const tried = await boss.post("/admin/scim/mapping/preview", { user: sample("pre@view.test"), mapping: { ...DEFAULT, displayName: "formatted", title: "ignore" } });
    expect(tried.data.fields).toMatchObject({ displayName: "Ada Lovelace", title: "" });
    expect((await boss.post("/admin/scim/mapping/preview", { user: { userName: "not-an-email" } })).status).toBe(422);
    expect((await db().query(`SELECT count(*)::int AS n FROM users`)).rows[0].n).toBe(before);
  });

  it("is for people who manage sign-in, refuses unknown choices, and is audited", async () => {
    const member = await (await createUser("member")).signIn();
    expect((await member.get("/admin/scim/mapping")).status).toBe(403);
    expect((await member.put("/admin/scim/mapping", DEFAULT)).status).toBe(403);
    expect((await member.post("/admin/scim/mapping/preview", { user: {} })).status).toBe(403);
    expect((await save({ ...DEFAULT, title: "department" })).status).toBe(400);
    expect((await save({ displayName: "displayName" })).status).toBe(400);
    expect((await save({ ...DEFAULT, extra: "x" })).status).toBe(204); // unknown keys are dropped, not stored
    expect(Object.keys((await boss.get("/admin/scim/mapping")).data.mapping).sort()).toEqual(Object.keys(DEFAULT).sort());
    const actions = (await db().query(`SELECT action FROM audit_log WHERE action = 'scim.mapping_changed' LIMIT 1`)).rows;
    expect(actions).toHaveLength(1);
  });
});
