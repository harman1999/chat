import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createUser, db, owner, unique, type Client, type TestUser } from "./helpers";

/** Playbooks: reusable step lists that become cards on a channel's board. */

describe("playbooks", () => {
  let boss: Client;
  let maker: TestUser;
  let makerClient: Client;
  let other: TestUser;
  let otherClient: Client;
  let channel = "";
  const made: string[] = [];
  const create = async (client: Client, steps = ["One", "Two", "Three"], name = unique("Onboarding")) => {
    const reply = await client.post("/playbooks", { name, steps });
    expect(reply.status, JSON.stringify(reply.data)).toBe(201);
    made.push(reply.data.id);
    return { id: reply.data.id as string, name };
  };

  beforeAll(async () => {
    boss = await owner();
    [maker, other] = [await createUser("member"), await createUser("member")];
    [makerClient, otherClient] = [await maker.signIn(), await other.signIn()];
    channel = (await boss.post("/channels", { name: unique("pb"), kind: "private" })).data.id;
    await boss.post(`/channels/${channel}/members`, { userIds: [maker.id] });
  });
  afterAll(async () => {
    if (made.length) await db().query(`DELETE FROM playbooks WHERE id = ANY($1)`, [made]);
    if (channel) await db().query(`DELETE FROM channels WHERE id = $1`, [channel]);
  });

  it("anyone can make one; the list shows it; names are unique and steps are checked", async () => {
    const { id, name } = await create(makerClient);
    const listed = (await otherClient.get("/playbooks")).data.items as { id: string; name: string; steps: string[]; createdBy: string }[];
    expect(listed.find((p) => p.id === id)).toMatchObject({ name, steps: ["One", "Two", "Three"], createdBy: maker.id });
    expect((await makerClient.post("/playbooks", { name: name.toUpperCase(), steps: ["x"] })).data.code).toBe("name_taken");
    expect((await makerClient.post("/playbooks", { name: unique("n"), steps: [] })).status).toBe(400);
    expect((await makerClient.post("/playbooks", { name: unique("n"), steps: ["  "] })).status).toBe(400);
    expect((await makerClient.post("/playbooks", { name: unique("n"), steps: Array.from({ length: 31 }, (_, i) => `s${i}`) })).status).toBe(400);
  });

  it("shows a guest none and lets a guest make none", async () => {
    // a member turned into a guest (the same rows an administrator's role change writes; guest accounts are off by default)
    const person = await createUser("member");
    const role = (await db().query(`SELECT id FROM roles WHERE kind = 'guest' AND workspace_id = (SELECT workspace_id FROM users WHERE id = $1)`, [person.id])).rows[0].id;
    await db().query(`UPDATE users SET role_id = $2, role = 'guest' WHERE id = $1`, [person.id, role]);
    const guest = await person.signIn();
    expect((await guest.get("/playbooks")).data.items).toEqual([]);
    expect((await guest.post("/playbooks", { name: unique("guestbook"), steps: ["x"] })).status).toBe(403);
  });

  it("is changed or deleted by its maker or an administrator, not by anyone else", async () => {
    const { id } = await create(makerClient);
    expect((await otherClient.patch(`/playbooks/${id}`, { steps: ["hijack"] })).data.code).toBe("forbidden");
    expect((await otherClient.delete(`/playbooks/${id}`)).status).toBe(403);
    expect((await makerClient.patch(`/playbooks/${id}`, { steps: ["A", "B"] })).status).toBe(204);
    expect(((await boss.get("/playbooks")).data.items as { id: string; steps: string[] }[]).find((p) => p.id === id)?.steps).toEqual(["A", "B"]);
    expect((await boss.patch(`/playbooks/${id}`, { name: unique("Renamed") })).status).toBe(204); // the owner may
    expect((await makerClient.patch(`/playbooks/${id}`, {})).status).toBe(400);
    expect((await makerClient.delete(`/playbooks/${id}`)).status).toBe(204);
    expect((await makerClient.delete(`/playbooks/${id}`)).status).toBe(404);
  });

  it("runs on a board: one card per step, in order, at the end of the column; members only", async () => {
    const { id, name } = await create(makerClient, ["Book a room", "Order laptop", "Send welcome"]);
    const columns = (await boss.get(`/channels/${channel}/board`)).data.columns as { id: string; cards: { title: string; description: string }[] }[];
    await boss.post(`/channels/${channel}/board/cards`, { columnId: columns[1].id, title: "already here" });

    const ran = await makerClient.post(`/channels/${channel}/board/playbooks`, { playbookId: id, columnId: columns[1].id });
    expect(ran.status, JSON.stringify(ran.data)).toBe(201);
    expect(ran.data.created).toBe(3);
    const after = (await boss.get(`/channels/${channel}/board`)).data.columns as typeof columns;
    expect(after[1].cards.map((c) => c.title)).toEqual(["already here", "Book a room", "Order laptop", "Send welcome"]);
    expect(after[1].cards[1].description).toContain(name);

    const first = await makerClient.post(`/channels/${channel}/board/playbooks`, { playbookId: id }); // default: the first column
    expect(first.status).toBe(201);
    expect(((await boss.get(`/channels/${channel}/board`)).data.columns[0].cards as { title: string }[]).map((c) => c.title)).toEqual(["Book a room", "Order laptop", "Send welcome"]);

    expect((await otherClient.post(`/channels/${channel}/board/playbooks`, { playbookId: id })).status).toBe(404); // not in the channel
    expect((await makerClient.post(`/channels/${channel}/board/playbooks`, { playbookId: "nope" })).status).toBe(404);
    expect((await makerClient.post(`/channels/${channel}/board/playbooks`, { playbookId: id, columnId: "nope" })).data.code).toBe("bad_column");
  });

  it("adds all the steps or none when the board is nearly full", async () => {
    const { id } = await create(makerClient, ["a", "b", "c"]);
    const columnId = (await boss.get(`/channels/${channel}/board`)).data.columns[2].id as string;
    const have = (await db().query(`SELECT count(*)::int AS n FROM board_cards WHERE channel_id = $1`, [channel])).rows[0].n as number;
    await db().query(`INSERT INTO board_cards (id, column_id, channel_id, title, position) SELECT 'bk_fill' || g, $1, $2, 'fill', g FROM generate_series(1, $3::int) g`, [columnId, channel, 499 - have]);
    const reply = await makerClient.post(`/channels/${channel}/board/playbooks`, { playbookId: id });
    expect(reply.data.code).toBe("limit");
    expect((await db().query(`SELECT count(*)::int AS n FROM board_cards WHERE channel_id = $1`, [channel])).rows[0].n).toBe(499);
  });

  it("is not run on an archived channel", async () => {
    const { id } = await create(makerClient);
    await boss.put(`/channels/${channel}/archive`, { isArchived: true });
    expect((await makerClient.post(`/channels/${channel}/board/playbooks`, { playbookId: id })).data.code).toBe("archived");
    await boss.put(`/channels/${channel}/archive`, { isArchived: false });
  });
});
