/**
 * Fetches the free DB-IP "City Lite" database (https://db-ip.com/db/download/ip-to-city-lite, CC BY 4.0) to
 * GEOIP_DB (default ./.geoip/dbip-city-lite.mmdb), so sign-in alerts can say roughly where a sign-in came
 * from. Run it now and then (the database is updated monthly): `npm run geoip-update`.
 *
 * The download goes to a temporary file, is opened and checked, and only then replaces the old one, so a
 * failed or damaged download leaves what you have. The app picks up the new file within a minute.
 * Only this download leaves the machine; looking addresses up later reads the file and sends nothing.
 */
import { createWriteStream, existsSync, mkdirSync, renameSync, rmSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGunzip } from "node:zlib";
import { geoipPath } from "../server/lib/geoip";
import { MmdbReader } from "../server/lib/mmdb";

const MAX_BYTES = 1024 * 1024 * 1024;
const month = (offset: number) => {
  const d = new Date();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() - offset);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
};

async function main() {
  const target = geoipPath();
  const temp = `${target}.download`;
  mkdirSync(dirname(target), { recursive: true });
  let lastError = "";
  // The file for the current month is published at the start of the month; before that, the last one will do.
  for (const ym of [month(0), month(1)]) {
    const url = `https://download.db-ip.com/free/dbip-city-lite-${ym}.mmdb.gz`;
    console.log(`Downloading ${url}`);
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(15 * 60_000) });
      if (!response.ok || !response.body) { lastError = `${url}: HTTP ${response.status}`; continue; }
      let bytes = 0;
      const limit = new Transform({
        transform(chunk, _enc, done) { bytes += chunk.length; done(bytes > MAX_BYTES ? new Error("the download is far bigger than expected") : null, chunk); },
      });
      await pipeline(Readable.fromWeb(response.body as never), createGunzip(), limit, createWriteStream(temp));
      // Never replace a good file with one that does not open or knows nothing.
      const reader = new MmdbReader(temp);
      const probe = reader.get("8.8.8.8");
      reader.close();
      if (!probe) throw new Error("the file opened but knows nothing about 8.8.8.8, so it looks damaged");
      renameSync(temp, target);
      console.log(`Saved ${target} (${Math.round(statSync(target).size / 1e6)} MB). Set GEOIP_DB to use another path.`);
      console.log("IP Geolocation by DB-IP (https://db-ip.com), CC BY 4.0: keep this credit where you describe the feature.");
      return;
    } catch (error) {
      lastError = `${url}: ${String((error as Error)?.message ?? error)}`;
    } finally {
      if (existsSync(temp)) rmSync(temp, { force: true });
    }
  }
  console.error(`Could not fetch the database. ${lastError}`);
  process.exit(1);
}

void main();
