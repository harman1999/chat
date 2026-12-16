import { mkdirSync } from "node:fs";
import { writeDb } from "../unit/mmdb-writer";

/** A tiny location database for the integration run: addresses in 203.0.113.0/24 (a documentation range) are in Mumbai. */
mkdirSync(".tmp-test-geoip", { recursive: true });
writeDb(".tmp-test-geoip/test.mmdb", {
  networks: [{ cidr: "203.0.113.0/24", record: { city: { names: { en: "Mumbai" } }, subdivisions: [{ names: { en: "Maharashtra" } }], country: { names: { en: "India" } } } }],
});
