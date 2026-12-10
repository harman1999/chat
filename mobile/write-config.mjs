// Writes capacitor.config.json for HELIX_URL (or --url=…). Refuses an address that is not https.
import { writeFileSync, mkdirSync } from "node:fs";
import { capacitorConfig } from "./config.mjs";

// The address and identifier come from the environment, or from the repository's .env (never from this file).
try { process.loadEnvFile(new URL("../.env", import.meta.url)); } catch { /* no .env: the environment has to supply them */ }

const address = process.env.HELIX_URL ?? process.argv.find((arg) => arg.startsWith("--url="))?.slice(6);
const config = capacitorConfig(address);
if (!config) {
  console.error("Set HELIX_URL=https://your-server (https only; http works only for localhost).");
  process.exit(1);
}
mkdirSync("www", { recursive: true });
writeFileSync("www/index.html", "<!doctype html><title>Helix</title>");
writeFileSync("capacitor.config.json", JSON.stringify(config, null, 2) + "\n");
console.log(`capacitor.config.json written for ${config.server.url}`);
