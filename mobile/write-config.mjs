// Writes capacitor.config.json for HELIX_URL (or --url=…). Refuses an address that is not https.
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { appOrigin } from "../desktop/policy.mjs";
import { allowsAnything, hostAllowed, parseAllowed } from "./allowed.mjs";
import { capacitorConfig, multiServerConfig } from "./config.mjs";

// The address and identifier come from the environment, or from the repository's .env (never from this file).
try { process.loadEnvFile(new URL("../.env", import.meta.url)); } catch { /* no .env: the environment has to supply them */ }

const address = process.env.HELIX_URL ?? process.argv.find((arg) => arg.startsWith("--url="))?.slice(6);
const allowedText = process.env.HELIX_ALLOWED_HOSTS ?? process.argv.find((arg) => arg.startsWith("--allowed="))?.slice(10);

if (allowedText) {
  // Several servers: no address is fixed; the app opens its launcher, and may navigate only to the hosts listed here.
  const parsed = parseAllowed(allowedText);
  if (parsed.error) { console.error(`HELIX_ALLOWED_HOSTS: ${parsed.error}.`); process.exit(1); }
  let first = null;
  if (address) {
    first = appOrigin(address);
    if (!first) { console.error("Set HELIX_URL=https://your-server (https only; http works only for localhost)."); process.exit(1); }
    if (!hostAllowed(parsed.patterns, new URL(first).host)) { console.error(`HELIX_URL ${first} is not covered by HELIX_ALLOWED_HOSTS.`); process.exit(1); }
  }
  mkdirSync("www", { recursive: true });
  const here = new URL(".", import.meta.url);
  const page = readFileSync(new URL("launcher.html", here), "utf8").replace("__HELIX_CONFIG__", () => JSON.stringify({ allowed: parsed.patterns, default: first }).replace(/</g, "\\u003c"));
  writeFileSync("www/index.html", page);
  for (const [from, to] of [["launcher.mjs", "launcher.mjs"], ["allowed.mjs", "allowed.mjs"], ["../desktop/servers.mjs", "servers.mjs"], ["../desktop/policy.mjs", "policy.mjs"], ["../public/icons/icon-192.png", "logo.png"]]) {
    copyFileSync(new URL(from, here), `www/${to}`);
  }
  writeFileSync("capacitor.config.json", JSON.stringify(multiServerConfig(parsed.patterns), null, 2) + "\n");
  console.log(`capacitor.config.json written for a multi-server app: may open ${parsed.patterns.join(", ")}${allowsAnything(parsed.patterns) ? "  (ANY server: the navigation lock is off)" : ""}`);
  process.exit(0);
}

const config = capacitorConfig(address);
if (!config) {
  console.error("Set HELIX_URL=https://your-server (https only; http works only for localhost).");
  process.exit(1);
}
mkdirSync("www", { recursive: true });
writeFileSync("www/index.html", "<!doctype html><title>Helix</title>");
writeFileSync("capacitor.config.json", JSON.stringify(config, null, 2) + "\n");
console.log(`capacitor.config.json written for ${config.server.url}`);
