import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { createUser, db, owner, unique, type Client, type TestUser } from "./helpers";

/** Task boards: one per channel, for its members. */

interface Card {
  id: string; title: string; assignees: { id: string; displayName: string }[]; dueDate: string | null; position: number;
  labels: { id: string; name: string; color: string }[]; checklistDone: number; checklistTotal: number;
}
interface Column { id: string; name: string; cards: Card[] }

describe("task boards", () => {
  let boss: Client;
  let channel = "";
  let member: TestUser;
  let memberClient: Client;
  let outsider: TestUser;
  let outsiderClient: Client;
  const board = async (): Promise<Column[]> => (await boss.get(`/channels/${channel}/board`)).data.columns;
  const addCard = async (columnId: string, title = unique("card"), extra: Record<string, unknown> = {}) => {
    const reply = await boss.post(`/channels/${channel}/board/cards`, { columnId, title, ...extra });
    expect(reply.status, JSON.stringify(reply.data)).toBe(201);
    return reply.data.id as string;
  };

  beforeAll(async () => {
    boss = await owner();
    member = await createUser("member");
    outsider = await createUser("member");
    memberClient = await member.signIn();
    outsiderClient = await outsider.signIn();
    const made = await boss.post("/channels", { name: unique("board"), kind: "private" });
    expect(made.status, JSON.stringify(made.data)).toBeLessThan(300);
    channel = made.data.id;
    const added = await boss.post(`/channels/${channel}/members`, { userIds: [member.id] });
    expect(added.status, JSON.stringify(added.data)).toBeLessThan(300);
  });
  afterAll(async () => {
    if (channel) await db().query(`DELETE FROM channels WHERE id = $1`, [channel]);
  });

  it("is made with three columns the first time, once even when asked at the same moment", async () => {
    const replies = await Promise.all([1, 2, 3, 4].map(() => boss.get(`/channels/${channel}/board`)));
    expect(replies.every((r) => r.status === 200)).toBe(true);
    expect((await board()).map((c) => c.name)).toEqual(["To do", "In progress", "Done"]);
  });

  it("is for members only: others get 404 for reading and for every change", async () => {
    const [todo] = await board();
    const id = await addCard(todo.id);
    expect((await outsiderClient.get(`/channels/${channel}/board`)).status).toBe(404);
    expect((await outsiderClient.post(`/channels/${channel}/board/cards`, { columnId: todo.id, title: "x" })).status).toBe(404);
    expect((await outsiderClient.patch(`/channels/${channel}/board/cards/${id}`, { title: "y" })).status).toBe(404);
    expect((await outsiderClient.delete(`/channels/${channel}/board/cards/${id}`)).status).toBe(404);
    expect((await outsiderClient.post(`/channels/${channel}/board/columns`, { name: "x" })).status).toBe(404);
    expect((await memberClient.get(`/channels/${channel}/board`)).status).toBe(200);
  });

  it("adds, edits and assigns cards, with a due date, to people in the channel only", async () => {
    const [todo] = await board();
    const id = await addCard(todo.id, "Write it", { assigneeIds: [member.id], dueDate: "2027-03-01", description: "details" });
    const card = (await board())[0].cards.find((c) => c.id === id) as Card;
    expect(card).toMatchObject({ title: "Write it", assignees: [{ id: member.id, displayName: member.name }], dueDate: "2027-03-01" });
    expect((await memberClient.patch(`/channels/${channel}/board/cards/${id}`, { title: "Written", dueDate: null, assigneeIds: [] })).status).toBe(204);
    expect((await board())[0].cards.find((c) => c.id === id)).toMatchObject({ title: "Written", dueDate: null, assignees: [] });
    expect((await boss.post(`/channels/${channel}/board/cards`, { columnId: todo.id, title: "t", assigneeIds: [outsider.id] })).data.code).toBe("bad_assignee");
    expect((await boss.patch(`/channels/${channel}/board/cards/${id}`, { assigneeIds: [outsider.id] })).status).toBe(400);
    expect((await boss.post(`/channels/${channel}/board/cards`, { columnId: todo.id, title: "t", dueDate: "2027-02-30" })).status).toBe(400);
    expect((await boss.post(`/channels/${channel}/board/cards`, { columnId: todo.id, title: "   " })).status).toBe(400);
  });

  it("gives a card to more than one person at once, each seeing it as their own", async () => {
    const [todo] = await board();
    const id = await addCard(todo.id, "Pair up", { assigneeIds: [member.id, boss.userId] });
    const card = (await board())[0].cards.find((c) => c.id === id) as Card;
    expect(card.assignees.map((a) => a.id).sort()).toEqual([boss.userId, member.id].sort());

    // Dropping down to one still works, and the one left behind is unaffected.
    expect((await boss.patch(`/channels/${channel}/board/cards/${id}`, { assigneeIds: [member.id] })).status).toBe(204);
    expect((await board())[0].cards.find((c) => c.id === id)?.assignees).toEqual([{ id: member.id, displayName: member.name }]);

    const memberMine = (await memberClient.get("/me/cards")).data.items as { id: string }[];
    expect(memberMine.map((c) => c.id)).toContain(id);
    expect((await boss.delete(`/channels/${channel}/board/cards/${id}`)).status).toBe(204);
  });

  it("tells the person a card is given to, once, and not for yourself, repeats, or people outside", async () => {
    const [todo] = await board();
    const mine = async () => ((await memberClient.get("/notifications")).data as { channelId: string | null; title: string; preview: string; actorId: string }[]).filter((n) => n.channelId === channel && n.title.includes("gave you a card"));
    const before = (await mine()).length;
    const id = await addCard(todo.id, "Notify me", { assigneeIds: [member.id] });
    let found = await mine();
    expect(found).toHaveLength(before + 1);
    expect(found[0]).toMatchObject({ preview: "Notify me", actorId: boss.userId });

    await boss.patch(`/channels/${channel}/board/cards/${id}`, { title: "Notify me again", assigneeIds: [member.id] }); // same person: nothing new
    expect(await mine()).toHaveLength(before + 1);
    await memberClient.patch(`/channels/${channel}/board/cards/${id}`, { assigneeIds: [member.id] }); // themselves
    await memberClient.patch(`/channels/${channel}/board/cards/${id}`, { assigneeIds: [] });
    expect(await mine()).toHaveLength(before + 1);
    await boss.patch(`/channels/${channel}/board/cards/${id}`, { assigneeIds: [member.id] }); // given again after being cleared
    found = await mine();
    expect(found).toHaveLength(before + 2);
    expect(found[0].preview).toBe("Notify me again");
    const own = await boss.post(`/channels/${channel}/board/cards`, { columnId: todo.id, title: "Mine", assigneeIds: [boss.userId] });
    expect(own.status).toBe(201);
    expect(((await boss.get("/notifications")).data as { title: string }[]).some((n) => n.title.includes("gave you a card"))).toBe(false);
    expect(((await outsiderClient.get("/notifications")).data as { title: string }[]).some((n) => n.title.includes("gave you a card"))).toBe(false);
  });

  it("announces every change live to the channel's members, and to nobody else", async () => {
    const WS = `ws://localhost:${process.env.WS_PORT ?? 3399}`;
    const origin = process.env.PUBLIC_URL ?? "https://localhost:3300";
    const listen = (client: Client) => {
      const heard: { channelId: string }[] = [];
      const socket = new WebSocket(WS, { headers: { cookie: client.cookie }, origin });
      socket.on("message", (raw) => {
        try {
          const frame = JSON.parse(raw.toString());
          if (frame.event === "board.updated") heard.push(frame.payload);
        } catch { /* not ours */ }
      });
      socket.on("error", () => undefined);
      return { heard, socket };
    };
    const inside = listen(memberClient);
    const outside = listen(outsiderClient);
    await new Promise((resolve) => setTimeout(resolve, 800)); // let the gateway finish setting both up
    const [todo] = await board();
    const wait = async (count: number) => {
      const end = Date.now() + 5_000;
      while (inside.heard.length < count && Date.now() < end) await new Promise((resolve) => setTimeout(resolve, 40));
    };
    const card = await addCard(todo.id, "live");
    await wait(1);
    await boss.patch(`/channels/${channel}/board/cards/${card}`, { title: "live 2" });
    await wait(2);
    await boss.delete(`/channels/${channel}/board/cards/${card}`);
    await wait(3);
    const column = await boss.post(`/channels/${channel}/board/columns`, { name: "Live" });
    await wait(4);
    await boss.patch(`/channels/${channel}/board/columns/${column.data.id}`, { name: "Live 2" });
    await wait(5);
    await boss.delete(`/channels/${channel}/board/columns/${column.data.id}`);
    await wait(6);
    expect(inside.heard).toHaveLength(6);
    expect(inside.heard.every((payload) => payload.channelId === channel)).toBe(true);
    expect(outside.heard).toHaveLength(0);
    inside.socket.close();
    outside.socket.close();
  });

  it("lets members comment on a card, counts them, tells the assignee, and lets only the author delete", async () => {
    const [todo] = await board();
    const card = await addCard(todo.id, "Discuss", { assigneeIds: [member.id] });
    const url = `/channels/${channel}/board/cards/${card}/comments`;
    const noticesFor = async (client: Client) => ((await client.get("/notifications")).data as { title: string; preview: string }[]).filter((n) => n.title.includes("commented on a card"));

    const made = await boss.post(url, { body: "  Looks good  " });
    expect(made.status, JSON.stringify(made.data)).toBe(201);
    const listed = (await memberClient.get(url)).data.items as { id: string; authorId: string; authorName: string; body: string }[];
    expect(listed).toMatchObject([{ id: made.data.id, authorId: boss.userId, body: "Looks good" }]);
    expect((await board())[0].cards.find((c: { id: string }) => c.id === card)).toMatchObject({ commentCount: 1 });
    const notices = await noticesFor(memberClient);
    expect(notices[0].preview).toContain("Discuss: Looks good");

    await memberClient.post(url, { body: "my own comment" }); // the assignee commenting is not told
    expect(await noticesFor(memberClient)).toHaveLength(notices.length);
    expect((await memberClient.delete(`${url}/${made.data.id}`)).data.code).toBe("forbidden"); // not theirs
    expect((await boss.delete(`${url}/${made.data.id}`)).status).toBe(204);
    expect((await boss.get(url)).data.items).toHaveLength(1);

    expect((await boss.post(url, { body: "   " })).status).toBe(400);
    expect((await boss.post(url, { body: "x".repeat(2001) })).status).toBe(400);
    expect((await outsiderClient.get(url)).status).toBe(404);
    expect((await outsiderClient.post(url, { body: "hi" })).status).toBe(404);
    expect((await boss.get(`/channels/${channel}/board/cards/nope/comments`)).status).toBe(404);
    expect((await boss.delete(`/channels/${channel}/board/cards/${card}`)).status).toBe(204);
    expect((await db().query(`SELECT count(*)::int AS n FROM board_card_comments WHERE card_id = $1`, [card])).rows[0].n).toBe(0);
  });

  it("limits comments per card", async () => {
    const [todo] = await board();
    const card = await addCard(todo.id, "Busy");
    await db().query(`INSERT INTO board_card_comments (id, card_id, channel_id, author_id, body) SELECT 'bm_t' || g, $1, $2, $3, 'x' FROM generate_series(1, 200) g`, [card, channel, boss.userId]);
    expect((await boss.post(`/channels/${channel}/board/cards/${card}/comments`, { body: "one more" })).data.code).toBe("limit");
  });

  it("moves a card to another column at a position, renumbering both", async () => {
    const [, doing] = await board();
    const a = await addCard(doing.id, "a");
    const b = await addCard(doing.id, "b");
    const mover = await addCard((await board())[0].id, "mover");
    expect((await boss.patch(`/channels/${channel}/board/cards/${mover}`, { columnId: doing.id, position: 1 })).status).toBe(204);
    const after = (await board())[1].cards;
    expect(after.map((c) => c.id).slice(0, 3)).toEqual([a, mover, b]);
    expect(after.map((c) => c.position)).toEqual(after.map((_, i) => i));
    expect((await board())[0].cards.some((c) => c.id === mover)).toBe(false);
  });

  it("changes nothing when a move names a column from another board", async () => {
    const other = await boss.post("/channels", { name: unique("board2"), kind: "public" });
    const foreign = (await boss.get(`/channels/${other.data.id}/board`)).data.columns[0].id;
    const id = await addCard((await board())[0].id, "stay");
    const reply = await boss.patch(`/channels/${channel}/board/cards/${id}`, { title: "renamed", columnId: foreign });
    expect(reply.status).toBe(400);
    expect((await board())[0].cards.find((c) => c.id === id)?.title).toBe("stay");
    expect((await boss.post(`/channels/${channel}/board/cards`, { columnId: foreign, title: "x" })).status).toBe(400);
    expect((await boss.delete(`/channels/${other.data.id}`)).status).toBeLessThan(500);
  });

  it("adds, renames and removes columns, removing only empty ones", async () => {
    const made = await boss.post(`/channels/${channel}/board/columns`, { name: "Review" });
    expect(made.status).toBe(201);
    expect((await boss.patch(`/channels/${channel}/board/columns/${made.data.id}`, { name: "QA" })).status).toBe(204);
    expect((await board()).at(-1)?.name).toBe("QA");
    await addCard(made.data.id);
    expect((await boss.delete(`/channels/${channel}/board/columns/${made.data.id}`)).data.code).toBe("column_not_empty");
    const card = (await board()).at(-1)!.cards[0].id;
    expect((await boss.delete(`/channels/${channel}/board/cards/${card}`)).status).toBe(204);
    expect((await boss.delete(`/channels/${channel}/board/columns/${made.data.id}`)).status).toBe(204);
    expect((await boss.delete(`/channels/${channel}/board/cards/${card}`)).status).toBe(404);
  });

  it("limits columns, and keeps an archived channel's board read-only", async () => {
    const full = await boss.post("/channels", { name: unique("board3"), kind: "public" });
    const id = full.data.id as string;
    let last = 0;
    for (let i = 0; i < 17; i += 1) last = (await boss.post(`/channels/${id}/board/columns`, { name: `c${i}` })).status;
    expect(last).toBe(201); // 3 default + 17 = 20
    expect((await boss.post(`/channels/${id}/board/columns`, { name: "one too many" })).data.code).toBe("limit");
    expect((await boss.put(`/channels/${channel}/archive`, { isArchived: true })).status).toBeLessThan(300);
    const [todo] = await board();
    expect((await boss.post(`/channels/${channel}/board/cards`, { columnId: todo.id, title: "late" })).data.code).toBe("archived");
    expect((await boss.get(`/channels/${channel}/board`)).status).toBe(200);
    await boss.put(`/channels/${channel}/archive`, { isArchived: false });
    await boss.delete(`/channels/${id}`);
  });

  it("goes away with the channel", async () => {
    const gone = await boss.post("/channels", { name: unique("board4"), kind: "public" });
    const columns = (await boss.get(`/channels/${gone.data.id}/board`)).data.columns;
    await boss.post(`/channels/${gone.data.id}/board/cards`, { columnId: columns[0].id, title: "x" });
    await db().query(`DELETE FROM channels WHERE id = $1`, [gone.data.id]);
    expect((await db().query(`SELECT count(*)::int AS n FROM board_cards WHERE channel_id = $1`, [gone.data.id])).rows[0].n).toBe(0);
    expect((await db().query(`SELECT count(*)::int AS n FROM board_columns WHERE channel_id = $1`, [gone.data.id])).rows[0].n).toBe(0);
  });

  it("labels cards, shared across the board, and taking one away clears it everywhere at once", async () => {
    const [todo] = await board();
    const cardA = await addCard(todo.id, "Labelled A");
    const cardB = await addCard(todo.id, "Labelled B");

    const made = await boss.post(`/channels/${channel}/board/labels`, { name: "Bug", color: "red" });
    expect(made.status, JSON.stringify(made.data)).toBe(201);
    const labelId = made.data.id as string;
    expect((await boss.get(`/channels/${channel}/board/labels`)).data.items).toMatchObject([{ name: "Bug", color: "red" }]);

    expect((await boss.put(`/channels/${channel}/board/cards/${cardA}/labels/${labelId}`)).status).toBe(204);
    expect((await boss.put(`/channels/${channel}/board/cards/${cardB}/labels/${labelId}`)).status).toBe(204);
    // Attaching twice is not an error.
    expect((await boss.put(`/channels/${channel}/board/cards/${cardA}/labels/${labelId}`)).status).toBe(204);

    let cards = (await board())[0].cards;
    expect(cards.find((c: Card) => c.id === cardA)).toMatchObject({ labels: [{ id: labelId, name: "Bug", color: "red" }] });
    expect(cards.find((c: Card) => c.id === cardB)).toMatchObject({ labels: [{ id: labelId, name: "Bug", color: "red" }] });

    expect((await boss.delete(`/channels/${channel}/board/cards/${cardA}/labels/${labelId}`)).status).toBe(204);
    cards = (await board())[0].cards;
    expect(cards.find((c: Card) => c.id === cardA)).toMatchObject({ labels: [] });
    expect(cards.find((c: Card) => c.id === cardB)).toMatchObject({ labels: [{ id: labelId }] });

    // Removing the label altogether takes it off every card that had it, not just one.
    expect((await boss.delete(`/channels/${channel}/board/labels/${labelId}`)).status).toBe(204);
    cards = (await board())[0].cards;
    expect(cards.find((c: Card) => c.id === cardB)).toMatchObject({ labels: [] });
    expect((await db().query(`SELECT count(*)::int AS n FROM board_card_labels WHERE label_id = $1`, [labelId])).rows[0].n).toBe(0);
  });

  it("refuses a label from a different board, and someone outside the channel", async () => {
    const [todo] = await board();
    const card = await addCard(todo.id, "Scoped");
    const other = await boss.post("/channels", { name: unique("board-other"), kind: "public" });
    const otherLabel = (await boss.post(`/channels/${other.data.id}/board/labels`, { name: "Elsewhere", color: "blue" })).data.id as string;

    expect((await boss.put(`/channels/${channel}/board/cards/${card}/labels/${otherLabel}`)).data.code).toBe("bad_label");
    expect((await outsiderClient.get(`/channels/${channel}/board/labels`)).status).toBe(404);
    expect((await outsiderClient.post(`/channels/${channel}/board/labels`, { name: "nope", color: "gray" })).status).toBe(404);

    await boss.delete(`/channels/${other.data.id}`);
  });

  it("limits labels per board", async () => {
    const full = await boss.post("/channels", { name: unique("board-labels"), kind: "public" });
    const id = full.data.id as string;
    let last = 0;
    for (let i = 0; i < 20; i += 1) last = (await boss.post(`/channels/${id}/board/labels`, { name: `l${i}`, color: "gray" })).status;
    expect(last).toBe(201);
    expect((await boss.post(`/channels/${id}/board/labels`, { name: "one too many", color: "gray" })).data.code).toBe("limit");
    await boss.delete(`/channels/${id}`);
  });

  it("keeps a per-card checklist, counted on the card and toggled item by item", async () => {
    const [todo] = await board();
    const card = await addCard(todo.id, "With a checklist");
    const url = `/channels/${channel}/board/cards/${card}/checklist`;

    const first = await boss.post(url, { text: "Write the tests" });
    expect(first.status, JSON.stringify(first.data)).toBe(201);
    const second = await boss.post(url, { text: "Ship it" });
    expect((await board())[0].cards.find((c: Card) => c.id === card)).toMatchObject({ checklistDone: 0, checklistTotal: 2 });

    expect((await boss.patch(`${url}/${first.data.id}`, { isDone: true })).status).toBe(204);
    const listed = (await memberClient.get(url)).data.items as { id: string; text: string; isDone: boolean }[];
    expect(listed).toMatchObject([{ id: first.data.id, text: "Write the tests", isDone: true }, { id: second.data.id, text: "Ship it", isDone: false }]);
    expect((await board())[0].cards.find((c: Card) => c.id === card)).toMatchObject({ checklistDone: 1, checklistTotal: 2 });

    expect((await boss.delete(`${url}/${second.data.id}`)).status).toBe(204);
    expect((await board())[0].cards.find((c: Card) => c.id === card)).toMatchObject({ checklistDone: 1, checklistTotal: 1 });

    expect((await boss.post(url, { text: "   " })).status).toBe(400);
    expect((await outsiderClient.get(url)).status).toBe(404);
    expect((await outsiderClient.post(url, { text: "sneaky" })).status).toBe(404);
    expect((await boss.delete(`/channels/${channel}/board/cards/${card}`)).status).toBe(204);
    expect((await db().query(`SELECT count(*)::int AS n FROM board_checklist_items WHERE card_id = $1`, [card])).rows[0].n).toBe(0);
  });

  it("limits checklist items per card", async () => {
    const [todo] = await board();
    const card = await addCard(todo.id, "Overloaded");
    await db().query(`INSERT INTO board_checklist_items (id, card_id, channel_id, text, position) SELECT 'bi_t' || g, $1, $2, 'x', g FROM generate_series(1, 100) g`, [card, channel]);
    expect((await boss.post(`/channels/${channel}/board/cards/${card}/checklist`, { text: "one more" })).data.code).toBe("limit");
  });

  it("collects a person's cards across every board at once: theirs to do, and theirs to hand out", async () => {
    const [todo] = await board();
    const assigned = await addCard(todo.id, unique("assigned to member"), { assigneeIds: [member.id] });
    const mine = await addCard(todo.id, unique("boss made this for themselves"), { assigneeIds: [boss.userId] });

    const memberMine = (await memberClient.get("/me/cards")).data.items as { id: string; assignees: { id: string }[]; createdBy: string | null }[];
    expect(memberMine.map((c) => c.id)).toContain(assigned);
    expect(memberMine.find((c) => c.id === assigned)).toMatchObject({ assignees: [{ id: member.id }], createdBy: boss.userId });

    const bossMine = (await boss.get("/me/cards")).data.items as { id: string; channelName: string; columnName: string }[];
    expect(bossMine.map((c) => c.id)).toContain(assigned); // boss made it, even though someone else holds it
    expect(bossMine.map((c) => c.id)).toContain(mine);
    expect(bossMine.find((c) => c.id === assigned)).toMatchObject({ columnName: "To do" });

    // Someone outside the channel never sees its cards, no matter who they're assigned to.
    const outsiderMine = (await outsiderClient.get("/me/cards")).data.items as { id: string }[];
    expect(outsiderMine.map((c) => c.id)).not.toContain(assigned);
  });
});
