import { describe, expect, it } from "vitest";
import { createUser, db, unique, type Client } from "./helpers";

/** Sidebar categories: a person's own groups for their channels and direct messages. */

const person = async (name: string) => (await createUser("member", name)).signIn();
const channel = async (client: Client, members: string[] = []) =>
  (await client.post("/channels", { name: unique("cat"), kind: "private", memberIds: members })).data.id as string;
const list = async (client: Client) => (await client.get("/sidebar/categories")).data.items as { id: string; name: string; position: number; channelIds: string[] }[];
const make = async (client: Client, name: string) => (await client.post("/sidebar/categories", { name })).data.id as string;
const file = (client: Client, channelId: string, categoryId: string | null) => client.put(`/channels/${channelId}/category`, { categoryId });

describe("categories", () => {
  it("are your own: made, listed in order, and invisible to everyone else", async () => {
    const a = await person("Cat Ann");
    const b = await person("Cat Ben");
    expect((await list(a))).toEqual([]);
    const work = await a.post("/sidebar/categories", { name: "Work" });
    expect(work.status).toBe(201);
    await a.post("/sidebar/categories", { name: "Friends" });
    expect((await list(a)).map((c) => c.name)).toEqual(["Work", "Friends"]);
    expect(await list(b)).toEqual([]);
    expect((await b.patch(`/sidebar/categories/${work.data.id}`, { name: "Mine now" })).status).toBe(404);
    expect((await b.delete(`/sidebar/categories/${work.data.id}`)).status).toBe(404);
    expect((await list(a)).map((c) => c.name)).toEqual(["Work", "Friends"]);
  });

  it("need a plain name, not a repeat of one you have (in any case), and at most twenty", async () => {
    const a = await person("Cat Names");
    for (const bad of ["", "   ", "x".repeat(41), "bad\u0000name", "tab\tname"]) {
      expect((await a.post("/sidebar/categories", { name: bad })).status, JSON.stringify(bad)).toBe(400);
    }
    expect((await a.post("/sidebar/categories", { name: "Projects" })).status).toBe(201);
    const again = await a.post("/sidebar/categories", { name: "projects" });
    expect(again.status).toBe(409);
    expect(again.data.code).toBe("name_taken");
    for (let n = 1; n < 20; n++) expect((await a.post("/sidebar/categories", { name: `c${n}` })).status).toBe(201);
    const over = await a.post("/sidebar/categories", { name: "one too many" });
    expect(over.status).toBe(409);
    expect(over.data.code).toBe("too_many_categories");
    // someone else may use the same names
    const b = await person("Cat Other");
    expect((await b.post("/sidebar/categories", { name: "Projects" })).status).toBe(201);
  });

  it("are renamed and moved, with positions that stay tidy", async () => {
    const a = await person("Cat Order");
    const one = await make(a, "One");
    const two = await make(a, "Two");
    const three = await make(a, "Three");
    expect((await a.patch(`/sidebar/categories/${three}`, { position: 0 })).status).toBe(200);
    expect((await list(a)).map((c) => [c.name, c.position])).toEqual([["Three", 0], ["One", 1], ["Two", 2]]);
    expect((await a.patch(`/sidebar/categories/${three}`, { position: 101 })).status).toBe(400);
    expect((await a.patch(`/sidebar/categories/${one}`, { position: 2 })).status).toBe(200);
    expect((await list(a)).map((c) => c.name)).toEqual(["Three", "Two", "One"]);
    expect((await a.patch(`/sidebar/categories/${two}`, { name: "Deux" })).status).toBe(200);
    const clash = await a.patch(`/sidebar/categories/${two}`, { name: "THREE" });
    expect(clash.status).toBe(409);
    expect((await a.patch(`/sidebar/categories/${two}`, { name: "DEUX" })).status).toBe(200); // its own name, in another case
    expect((await a.patch(`/sidebar/categories/${two}`, {})).status).toBe(400);
  });
});

describe("filing conversations", () => {
  it("puts a channel or a direct message in one category at a time, and takes it out again", async () => {
    const a = await person("Cat Filer");
    const friend = await createUser("member", "Cat Friend");
    const work = await make(a, "Work");
    const home = await make(a, "Home");
    const ch = await channel(a);
    const dm = (await a.post("/dms", { userId: friend.id })).data.id as string;

    expect((await file(a, ch, work)).status).toBe(204);
    expect((await file(a, dm, work)).status).toBe(204);
    expect((await list(a)).find((c) => c.id === work)?.channelIds.sort()).toEqual([ch, dm].sort());
    expect((await file(a, ch, home)).status).toBe(204); // moved, not copied
    const after = await list(a);
    expect(after.find((c) => c.id === work)?.channelIds).toEqual([dm]);
    expect(after.find((c) => c.id === home)?.channelIds).toEqual([ch]);
    expect((await file(a, ch, null)).status).toBe(204);
    expect((await list(a)).flatMap((c) => c.channelIds)).toEqual([dm]);
  });

  it("only for conversations you are in and categories that are yours", async () => {
    const a = await person("Cat Strict");
    const b = await person("Cat Stranger");
    const mine = await make(a, "Mine");
    const theirs = await make(b, "Theirs");
    const aChannel = await channel(a);
    const bChannel = await channel(b);
    expect((await file(a, bChannel, mine)).status).toBe(404); // not in that channel
    expect((await file(a, aChannel, theirs)).status).toBe(404); // not their category
    expect((await file(a, aChannel, "sc_does-not-exist")).status).toBe(404);
    expect((await file(a, "c_does-not-exist", null)).status).toBe(404);
    expect((await file(a, aChannel, mine)).status).toBe(204);
    expect((await list(b)).flatMap((c) => c.channelIds)).toEqual([]); // filing is personal: nothing shows for anyone else
  });

  it("is forgotten when you leave the conversation, and when the category is deleted", async () => {
    const a = await createUser("member", "Cat Leaver");
    const client = await a.signIn();
    const work = await make(client, "Work");
    const left = await channel(client);
    const kept = await channel(client);
    await file(client, left, work);
    await file(client, kept, work);
    await db().query(`DELETE FROM channel_members WHERE channel_id = $1 AND user_id = $2`, [left, a.id]);
    expect((await list(client))[0].channelIds).toEqual([kept]); // not shown for a channel they are no longer in

    expect((await client.delete(`/sidebar/categories/${work}`)).status).toBe(204);
    expect(await list(client)).toEqual([]);
    expect((await db().query(`SELECT 1 FROM sidebar_category_channels WHERE user_id = $1`, [a.id])).rowCount).toBe(0);
    expect((await client.get("/channels")).status).toBeLessThan(500);
  });
});
