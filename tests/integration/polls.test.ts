import { describe, expect, it } from "vitest";
import { createUser, db, unique, type Client } from "./helpers";

async function privateChannel(maker: Client, memberIds: string[]) {
  const made = await maker.post("/channels", { name: unique("poll"), kind: "private", memberIds });
  return made.data.id as string;
}

describe("polls", () => {
  it("is a message with options, and casts, changes and retracts a single vote", async () => {
    const author = await (await createUser("member", "Poll Author")).signIn();
    const voter = await (await createUser("member", "Poll Voter")).signIn();
    const channelId = await privateChannel(author, [voter.userId]);

    const posted = await author.post(`/channels/${channelId}/messages`, {
      body: "Lunch?",
      poll: { options: ["Pizza", "Tacos", "Sushi"] },
    });
    expect(posted.status, JSON.stringify(posted.data)).toBe(201);
    expect(posted.data.kind).toBe("poll");
    expect(posted.data.body).toBe("Lunch?");
    expect(posted.data.poll.options.map((o: { text: string }) => o.text)).toEqual(["Pizza", "Tacos", "Sushi"]);
    expect(posted.data.poll.totalVotes).toBe(0);
    expect(posted.data.poll.myOptionId).toBeNull();
    const messageId = posted.data.id as string;
    const [pizza, tacos] = posted.data.poll.options as { id: string; text: string }[];

    // Cast a vote.
    expect((await voter.post(`/messages/${messageId}/vote`, { optionId: pizza.id })).status).toBe(204);
    let got = await voter.get(`/channels/${channelId}/messages`);
    let mine = got.data.items.find((m: { id: string }) => m.id === messageId);
    expect(mine.poll.myOptionId).toBe(pizza.id);
    expect(mine.poll.totalVotes).toBe(1);
    expect(mine.poll.options.find((o: { id: string }) => o.id === pizza.id).votes).toBe(1);

    // The author sees the same tally, but not as their own vote.
    got = await author.get(`/channels/${channelId}/messages`);
    const authorsView = got.data.items.find((m: { id: string }) => m.id === messageId);
    expect(authorsView.poll.myOptionId).toBeNull();
    expect(authorsView.poll.totalVotes).toBe(1);

    // Change the vote: still one vote total, moved to the other option.
    expect((await voter.post(`/messages/${messageId}/vote`, { optionId: tacos.id })).status).toBe(204);
    got = await voter.get(`/channels/${channelId}/messages`);
    mine = got.data.items.find((m: { id: string }) => m.id === messageId);
    expect(mine.poll.myOptionId).toBe(tacos.id);
    expect(mine.poll.totalVotes).toBe(1);
    expect(mine.poll.options.find((o: { id: string }) => o.id === pizza.id).votes).toBe(0);
    expect(mine.poll.options.find((o: { id: string }) => o.id === tacos.id).votes).toBe(1);

    // Retract it entirely.
    expect((await voter.delete(`/messages/${messageId}/vote`)).status).toBe(204);
    got = await voter.get(`/channels/${channelId}/messages`);
    mine = got.data.items.find((m: { id: string }) => m.id === messageId);
    expect(mine.poll.myOptionId).toBeNull();
    expect(mine.poll.totalVotes).toBe(0);
  });

  it("refuses an option that does not belong to the poll", async () => {
    const author = await (await createUser("member", "Poll Cross A")).signIn();
    const voter = await (await createUser("member", "Poll Cross B")).signIn();
    const channelId = await privateChannel(author, [voter.userId]);
    const first = (await author.post(`/channels/${channelId}/messages`, { body: "A?", poll: { options: ["Yes", "No"] } })).data;
    const second = (await author.post(`/channels/${channelId}/messages`, { body: "B?", poll: { options: ["Up", "Down"] } })).data;
    const foreignOption = second.poll.options[0].id;

    const vote = await voter.post(`/messages/${first.id}/vote`, { optionId: foreignOption });
    expect(vote.status).toBe(422);
    expect(vote.data.code).toBe("unknown_option");
  });

  it("refuses a vote on a closed poll (past closesAt, or its vote limit reached)", async () => {
    const author = await (await createUser("member", "Poll Close A")).signIn();
    const voter = await (await createUser("member", "Poll Close B")).signIn();
    const channelId = await privateChannel(author, [voter.userId]);

    const timed = (
      await author.post(`/channels/${channelId}/messages`, {
        body: "Already closed?",
        poll: { options: ["Yes", "No"], closesAt: new Date(Date.now() - 60_000).toISOString() },
      })
    ).data;
    const closedVote = await voter.post(`/messages/${timed.id}/vote`, { optionId: timed.poll.options[0].id });
    expect(closedVote.status).toBe(422);
    expect(closedVote.data.code).toBe("poll_closed");

    const capped = (
      await author.post(`/channels/${channelId}/messages`, { body: "One vote only?", poll: { options: ["Yes", "No"], maxVotes: 1 } })
    ).data;
    expect((await voter.post(`/messages/${capped.id}/vote`, { optionId: capped.poll.options[0].id })).status).toBe(204);
    const afterCap = await author.post(`/messages/${capped.id}/vote`, { optionId: capped.poll.options[1].id });
    expect(afterCap.status).toBe(422);
    expect(afterCap.data.code).toBe("poll_closed");
  });

  it("is refused to someone outside the channel, and needs at least 2 options and a question", async () => {
    const author = await (await createUser("member", "Poll Perm A")).signIn();
    const outsider = await (await createUser("member", "Poll Perm B")).signIn();
    const channelId = await privateChannel(author, []);

    const posted = (await author.post(`/channels/${channelId}/messages`, { body: "Q?", poll: { options: ["A", "B"] } })).data;
    const vote = await outsider.post(`/messages/${posted.id}/vote`, { optionId: posted.poll.options[0].id });
    expect(vote.status).toBe(404); // a message id reveals nothing to someone outside the channel

    expect((await author.post(`/channels/${channelId}/messages`, { body: "Q?", poll: { options: ["Only one"] } })).status).toBe(400);
    expect((await author.post(`/channels/${channelId}/messages`, { body: "", poll: { options: ["A", "B"] } })).status).toBe(400);
  });

  it("stores the kind and each option as real rows", async () => {
    const author = await (await createUser("member", "Poll Row")).signIn();
    const channelId = await privateChannel(author, []);
    const posted = (await author.post(`/channels/${channelId}/messages`, { body: "Row check?", poll: { options: ["X", "Y", "Z"] } })).data;

    const row = (await db().query(`SELECT kind FROM messages WHERE id = $1`, [posted.id])).rows[0];
    expect(row.kind).toBe("poll");
    const options = (await db().query(`SELECT text, position FROM poll_options WHERE message_id = $1 ORDER BY position`, [posted.id])).rows;
    expect(options.map((o: { text: string }) => o.text)).toEqual(["X", "Y", "Z"]);
  });
});
