import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL(".", import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      "@": `${root}src`,
      "@server": `${root}server`,
    },
  },
  test: {
    projects: [
      {
        extends: true,
        test: {
          // Pure functions and rules: no database, no server, runs in a second or two.
          name: "unit",
          include: ["tests/unit/**/*.test.ts"],
        },
      },
      {
        extends: true,
        test: {
          // Drives the real application over HTTP, against real Postgres, Redis and
          // (for the mail tests) a mail catcher. Needs `npm run test:integration`,
          // which starts all of that.
          name: "integration",
          include: ["tests/integration/**/*.test.ts"],
          globalSetup: ["tests/integration/global-setup.ts"],
          // One database and one Redis: files running side by side would race on rows.
          fileParallelism: false,
          testTimeout: 30_000,
          hookTimeout: 60_000,
        },
      },
    ],
  },
});
