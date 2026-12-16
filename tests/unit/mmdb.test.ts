import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { MmdbReader } from "../../server/lib/mmdb";
import { writeDb, type V } from "./mmdb-writer";

const dir = mkdtempSync(join(tmpdir(), "mmdb-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const place = (city: string, country: string, region?: string): V => ({
  city: { names: { en: city } },
  country: { iso_code: country.slice(0, 2).toUpperCase(), names: { en: country } },
  ...(region ? { subdivisions: [{ names: { en: region } }] } : {}),
});

describe("MmdbReader", () => {
  for (const recordSize of [24, 28, 32] as const) {
    it(`finds the most specific network for IPv4 and IPv6 addresses, with ${recordSize}-bit records`, () => {
      const path = join(dir, `db-${recordSize}.mmdb`);
      writeDb(path, {
        recordSize,
        networks: [
          { cidr: "8.8.0.0/16", record: place("Mountain View", "United States", "California") },
          { cidr: "8.8.8.0/24", record: place("Specific Town", "United States") },
          { cidr: "203.0.113.0/24", record: place("Mumbai", "India", "Maharashtra") },
          { cidr: "2001:db8::/32", record: place("Zurich", "Switzerland") },
        ],
      });
      const db = new MmdbReader(path);
      const city = (ip: string) => ((db.get(ip) as { city?: { names: { en: string } } } | null)?.city?.names.en ?? null);
      expect(city("8.8.4.4")).toBe("Mountain View");
      expect(city("8.8.8.8")).toBe("Specific Town");
      expect(city("203.0.113.77")).toBe("Mumbai");
      expect(city("2001:db8::1")).toBe("Zurich");
      expect(city("::ffff:203.0.113.5")).toBe("Mumbai"); // an IPv4 address written the IPv6 way
      expect(city("9.9.9.9")).toBeNull();
      expect(city("2001:db9::1")).toBeNull();
      expect((db.get("203.0.113.1") as { subdivisions: { names: { en: string } }[] }).subdivisions[0].names.en).toBe("Maharashtra");
      db.close();
    });
  }

  it("follows pointers to shared values, reads long strings, numbers and booleans", () => {
    const path = join(dir, "values.mmdb");
    const long = "x".repeat(400);
    writeDb(path, {
      shared: ["Shared Land"],
      networks: [{ cidr: "198.51.100.0/24", record: { country: { names: { en: { pointer: 0 } as unknown as string } }, long, big: 70_000, small: 5, ratio: 1.5, flag: true, off: false, list: ["a", "b"] } }],
    });
    const db = new MmdbReader(path);
    const record = db.get("198.51.100.9") as Record<string, any>;
    expect(record.country.names.en).toBe("Shared Land");
    expect(record.long).toBe(long);
    expect(record).toMatchObject({ big: 70_000, small: 5, ratio: 1.5, flag: true, off: false, list: ["a", "b"] });
    db.close();
  });

  it("answers null, never an error, for something that is not an address", () => {
    const path = join(dir, "bad.mmdb");
    writeDb(path, { networks: [{ cidr: "10.0.0.0/8", record: place("Somewhere", "Nowhere") }] });
    const db = new MmdbReader(path);
    for (const text of ["", "not an ip", "999.1.1.1", "1.2.3", "::g", "1:2:3:4:5:6:7:8:9", "8.8.8.8/24"]) expect(db.get(text), text).toBeNull();
    db.close();
  });

  it("refuses a file that is not a MaxMind database", () => {
    const path = join(dir, "junk.mmdb");
    writeFileSync(path, Buffer.from("this is not a database at all"));
    expect(() => new MmdbReader(path)).toThrow(/not a MaxMind DB/);
    writeFileSync(join(dir, "empty.mmdb"), Buffer.alloc(0));
    expect(() => new MmdbReader(join(dir, "empty.mmdb"))).toThrow();
  });
});
