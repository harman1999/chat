import { mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { describeLocation, isPublicAddress, locate, resetGeoip } from "../../server/lib/geoip";
import { writeDb } from "./mmdb-writer";

const dir = mkdtempSync(join(tmpdir(), "geoip-"));
const file = join(dir, "city.mmdb");
const mumbai = { city: { names: { en: "Mumbai" } }, subdivisions: [{ names: { en: "Maharashtra" } }], country: { names: { en: "India" } } };

beforeAll(() => {
  writeDb(file, { networks: [{ cidr: "203.0.113.0/24", record: mumbai }, { cidr: "198.51.100.0/24", record: { country: { names: { en: "Singapore" } }, city: { names: { en: "Singapore" } } } }, { cidr: "10.0.0.0/8", record: mumbai }] });
  process.env.GEOIP_DB = file;
});
afterEach(() => resetGeoip());
afterAll(() => { delete process.env.GEOIP_DB; resetGeoip(); rmSync(dir, { recursive: true, force: true }); });

describe("locate", () => {
  it("says roughly where a public address is, and nothing for one the database does not know", () => {
    expect(locate("203.0.113.9")).toBe("Mumbai, Maharashtra, India");
    expect(locate("198.51.100.1")).toBe("Singapore"); // a city named like its country is not repeated
    expect(locate("192.0.2.1")).toBeNull();
  });
  it("never looks up this machine, a private network or something that is not an address, even if the database lists it", () => {
    for (const address of ["10.1.2.3", "127.0.0.1", "192.168.1.1", "172.16.0.1", "169.254.1.1", "100.64.0.1", "::1", "fe80::1", "fd00::1", "", "nonsense"]) expect(locate(address), address).toBeNull();
    expect(locate(null)).toBeNull();
    expect(locate(undefined)).toBeNull();
  });
  it("answers null, without failing, when there is no database or it is not a database", () => {
    process.env.GEOIP_DB = join(dir, "missing.mmdb");
    expect(locate("203.0.113.9")).toBeNull();
    resetGeoip();
    process.env.GEOIP_DB = join(dir, "not-a-db.txt");
    writeFileSync(process.env.GEOIP_DB, "plain text");
    expect(locate("203.0.113.9")).toBeNull();
    process.env.GEOIP_DB = file;
  });
  it("starts using a replaced file (the monthly update) without a restart", () => {
    expect(locate("203.0.113.9")).toBe("Mumbai, Maharashtra, India");
    writeDb(file, { networks: [{ cidr: "203.0.113.0/24", record: { city: { names: { en: "Pune" } }, country: { names: { en: "India" } } } }] });
    const later = new Date(Date.now() + 5_000);
    utimesSync(file, later, later);
    // Within the minute it keeps what it has; once the check is due it notices the new file.
    const real = Date.now;
    Date.now = () => real() + 61_000;
    try { expect(locate("203.0.113.9")).toBe("Pune, India"); } finally { Date.now = real; }
  });
});

describe("isPublicAddress", () => {
  it("separates the internet from local ranges, including IPv4 written as IPv6", () => {
    expect(isPublicAddress("8.8.8.8")).toBe(true);
    expect(isPublicAddress("2001:4860:4860::8888")).toBe(true);
    expect(isPublicAddress("::ffff:8.8.8.8")).toBe(true);
    expect(isPublicAddress("::ffff:10.0.0.1")).toBe(false);
    expect(isPublicAddress("172.32.0.1")).toBe(true); // just outside 172.16/12
    expect(isPublicAddress("100.128.0.1")).toBe(true); // just outside 100.64/10
    expect(isPublicAddress("224.0.0.1")).toBe(false);
  });
});

describe("describeLocation", () => {
  it("leaves out what is missing, and gives null for nothing useful", () => {
    expect(describeLocation({ country: { names: { en: "India" } } })).toBe("India");
    expect(describeLocation({ city: { names: { fr: "Bombay" } }, country: { names: { en: "India" } } })).toBe("India");
    expect(describeLocation({})).toBeNull();
    expect(describeLocation(null)).toBeNull();
    expect(describeLocation("a string")).toBeNull();
    expect(describeLocation([1, 2])).toBeNull();
  });
});
