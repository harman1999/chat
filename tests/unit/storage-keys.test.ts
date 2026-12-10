import { describe, expect, it } from "vitest";
import { datedKey, dayFolder, storageKeyFor } from "../../server/lib/storage";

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

  it("keeps a file under files/<day>/, with a name that is safe to store", () => {
    const now = new Date("2026-12-10T12:00:00Z");
    expect(storageKeyFor("att_abc", "photo.jpeg", now)).toBe("files/20261210/att_abc-photo.jpeg");
    // nothing in the name can climb out of the folder or add a level
    const hostile = storageKeyFor("att_abc", "../../etc/passwd", now);
    expect(hostile.startsWith("files/20261210/att_abc-")).toBe(true);
    expect(hostile.slice("files/20261210/".length)).not.toContain("/");
    expect(hostile).not.toContain("..".concat("/"));
  });

  it("keeps avatars, logos and emoji under their own kind and the day", () => {
    const now = new Date("2026-12-10T12:00:00Z");
    expect(datedKey("avatars", "u_1", "pic", now)).toBe("avatars/20261210/u_1/pic");
    expect(datedKey("workspace-logos", "ws_1", "logo", now)).toBe("workspace-logos/20261210/ws_1/logo");
    expect(datedKey("emoji", "ws_1", "party", now)).toBe("emoji/20261210/ws_1/party");
  });
});
