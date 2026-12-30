import { describe, expect, it } from "vitest";
import { datedKey, dayFolder, dayFolderOf, finalKeyFor, localStorage, pendingKeyFor } from "../../server/lib/storage";

describe("where stored objects are kept", () => {
  it("names the day folder YYYYMMDD, in UTC (so a listing is in date order)", () => {
    expect(dayFolder(new Date("2026-12-10T09:00:00Z"))).toBe("20261210");
    expect(dayFolder(new Date("2027-01-05T00:00:00Z"))).toBe("20270105");
    // 23:30 on the 31st in UTC is still the 31st, wherever the server's clock zone is
    expect(dayFolder(new Date("2026-12-31T23:30:00Z"))).toBe("20261231");
    expect(dayFolder(new Date("2027-01-01T00:00:00Z"))).toBe("20270101");
  });

  it("sorts in date order across months and years", () => {
    const days = ["2027-01-05", "2026-12-10", "2026-02-20", "2026-12-09"].map((d) => dayFolder(new Date(`${d}T12:00:00Z`)));
    expect([...days].sort()).toEqual(["20260220", "20261209", "20261210", "20270105"]);
  });

  it("keeps a freshly-uploaded file under a pending path, with no channel known yet", () => {
    const now = new Date("2026-12-10T12:00:00Z");
    expect(pendingKeyFor("att_abc", "u_1", "photo.jpeg", now)).toBe(
      "files/20261210/teams/none/channels/pending/users/u_1/att_abc/photo.jpeg",
    );
    // nothing in the name can climb out of the folder or add a level
    const hostile = pendingKeyFor("att_abc", "u_1", "../../etc/passwd", now);
    expect(hostile.startsWith("files/20261210/teams/none/channels/pending/users/u_1/att_abc/")).toBe(true);
    expect(hostile.split("/").slice(9).join("/")).not.toContain("/");
  });

  it("reads the day folder back out of a key, for a later move to keep the original upload date", () => {
    expect(dayFolderOf("files/20261210/teams/none/channels/pending/users/u_1/att_abc/photo.jpeg")).toBe("20261210");
    expect(dayFolderOf("nonsense")).toBe(dayFolder());
  });

  it("places a file once it is attached, grouped by team, channel and sender, keeping the original day", () => {
    expect(finalKeyFor("att_abc", "u_1", "photo.jpeg", "ch_42", "team_7", "20261210")).toBe(
      "files/20261210/teams/team_7/channels/ch_42/users/u_1/att_abc/photo.jpeg",
    );
    // a channel with no team (and a direct message, which has no team either)
    expect(finalKeyFor("att_abc", "u_1", "photo.jpeg", "ch_dm", null, "20261210")).toBe(
      "files/20261210/teams/none/channels/ch_dm/users/u_1/att_abc/photo.jpeg",
    );
  });

  it("keeps avatars, logos and emoji under their own kind and the day", () => {
    const now = new Date("2026-12-10T12:00:00Z");
    expect(datedKey("avatars", "u_1", "pic", now)).toBe("avatars/20261210/u_1/pic");
    expect(datedKey("workspace-logos", "ws_1", "logo", now)).toBe("workspace-logos/20261210/ws_1/logo");
    expect(datedKey("emoji", "ws_1", "party", now)).toBe("emoji/20261210/ws_1/party");
  });

  it("actually moves a file on disk from its pending path to its final one", async () => {
    const pending = pendingKeyFor("att_move", "u_1", "a.txt", new Date("2026-12-10T12:00:00Z"));
    const final = finalKeyFor("att_move", "u_1", "a.txt", "ch_42", null, dayFolderOf(pending));
    await localStorage.put(pending, Buffer.from("hello"));
    await localStorage.move(pending, final);
    expect(await localStorage.exists(pending)).toBe(false);
    expect(await localStorage.exists(final)).toBe(true);
    expect((await localStorage.get(final)).toString()).toBe("hello");
    await localStorage.remove(final);
  });
});
