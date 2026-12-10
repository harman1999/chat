import { startFakeClamd } from "./fake-clamd";

/**
 * Runs the stand-in scanner on its own, for the browser tests (the integration tests start it themselves, in
 * global-setup). Started by scripts/test-integration.sh and stopped with it.
 */
await startFakeClamd(Number(process.env.CLAMAV_PORT) || 13310);
console.log("fake clamd listening");
