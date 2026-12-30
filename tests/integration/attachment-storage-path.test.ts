import { describe, expect, it } from "vitest";
import { createUser, db, request, unique, type Client } from "./helpers";

/**
 * A file is scanned and stored the moment it is picked, before the message that will carry it is
 * sent — so its storage key starts under a placeholder path with no channel in it. Once it is
 * actually attached to a message, it is moved to its final path
 * (files/<day>/teams/<team or "none">/channels/<channel>/users/<uploader>/<file id>/<name>) and the
 * database's storage_key is updated to match.
 */

async function channel(maker: Client, memberIds: string[] = []) {
  const made = await maker.post("/channels", { name: unique("storage"), kind: "private", memberIds });
  expect(made.status).toBe(201);
  return made.data.id as string;
}

async function upload(client: Client, name: string, text = "hello") {
  const ticket = await client.post("/files/upload-ticket", { fileName: name, mimeType: "text/plain", sizeBytes: text.length });
  expect(ticket.status).toBe(200);
  const put = await request("PUT", ticket.data.uploadUrl, { raw: new Uint8Array(Buffer.from(text)), cookie: client.cookie, ip: client.ip, headers: { "content-type": "text/plain" } });
  expect(put.status).toBe(204);
  return ticket.data.attachmentId as string;
}

const attachmentRow = async (id: string) =>
  (await db().query(`SELECT storage_key, channel_id, message_id FROM attachments WHERE id = $1`, [id])).rows[0] as
    | { storage_key: string; channel_id: string | null; message_id: string | null }
    | undefined;

describe("a file's storage path once it is sent", () => {
  it("starts under a pending path with no channel, and moves to the real one once attached to a message", async () => {
    const author = await (await createUser("member", "Storage Path Author")).signIn();
    const channelId = await channel(author);
    const fileId = await upload(author, "notes.txt");

    const before = await attachmentRow(fileId);
    expect(before?.channel_id).toBeNull();
    expect(before?.storage_key).toMatch(/^files\/\d{8}\/teams\/none\/channels\/pending\/users\/.+\/att_.+\/notes\.txt$/);
    const day = before!.storage_key.split("/")[1];

    const posted = await author.post(`/channels/${channelId}/messages`, { body: "here", attachmentIds: [fileId] });
    expect(posted.status).toBe(201);

    const after = await attachmentRow(fileId);
    expect(after?.channel_id).toBe(channelId);
    expect(after?.storage_key).toBe(`files/${day}/teams/none/channels/${channelId}/users/${author.userId}/${fileId}/notes.txt`);

    // The content is still reachable at its new key, through the same route — the move did not lose it.
    const content = await author.get(`/files/${fileId}/content`);
    expect(content.status).toBe(200);
  });

  it("is put in its channel's team folder when the channel belongs to one", async () => {
    const author = await (await createUser("admin", "Storage Path Team")).signIn();
    const team = await author.post("/teams", { name: unique("team") });
    expect(team.status).toBe(201);
    const made = await author.post("/channels", { name: unique("team-ch"), kind: "private", memberIds: [], teamId: team.data.id });
    expect(made.status).toBe(201);
    const channelId = made.data.id as string;

    const fileId = await upload(author, "report.txt");
    const posted = await author.post(`/channels/${channelId}/messages`, { body: "here", attachmentIds: [fileId] });
    expect(posted.status).toBe(201);

    const after = await attachmentRow(fileId);
    expect(after?.storage_key).toContain(`/teams/${team.data.id}/channels/${channelId}/`);
  });

  it("is never moved to another person's uploads, and a message without a matching attachment id just gets no file", async () => {
    const author = await (await createUser("member", "Storage Path Owner")).signIn();
    const stranger = await (await createUser("member", "Storage Path Stranger")).signIn();
    const channelId = await channel(author, [stranger.userId]);

    const fileId = await upload(stranger, "theirs.txt");
    const posted = await author.post(`/channels/${channelId}/messages`, { body: "not mine", attachmentIds: [fileId] });
    expect(posted.status).toBe(201);

    // The attachment stayed exactly where it was: a mismatched uploader is simply not linked (existing
    // rule, unaffected by the storage-path change), so nothing is moved for it either.
    const after = await attachmentRow(fileId);
    expect(after?.message_id).toBeNull();
    expect(after?.storage_key).toMatch(/^files\/\d{8}\/teams\/none\/channels\/pending\//);
  });
});
