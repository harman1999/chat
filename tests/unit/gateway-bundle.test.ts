import { build } from "esbuild";
import { describe, expect, it } from "vitest";

// The gateway is bundled without Next (scripts/build-server.mjs leaves "next" external, so any file that reaches
// next/headers makes the Docker gateway crash at start). Found when a workflow change pulled session.ts in through
// permissions.ts; the live site runs the gateway from source and did not show it.
describe("the gateway bundle", () => {
  it("does not reach Next.js or the cookie-reading session module", async () => {
    const result = await build({
      entryPoints: ["server/ws/server.ts"],
      bundle: true,
      platform: "node",
      format: "esm",
      write: false,
      metafile: true,
      logLevel: "silent",
      external: ["pg-native", "bufferutil", "utf-8-validate", "cpu-features", "next"],
      alias: { "@": "./src" },
    });
    const files = Object.keys(result.metafile.inputs);
    expect(files.filter((file) => /(^|\/)lib\/session\.ts$/.test(file))).toEqual([]);
    const staticNext = Object.entries(result.metafile.inputs).flatMap(([file, info]) =>
      info.imports.filter((entry) => entry.kind === "import-statement" && entry.external && /^next(\/|$)/.test(entry.path)).map(() => file),
    );
    expect(staticNext).toEqual([]);
  }, 60_000);
});
