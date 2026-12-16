import { defineConfig, devices } from "@playwright/test";

/**
 * Browser tests: a real Chromium against the real production build, the gateway, Postgres and Redis that
 * `npm run test:e2e` starts (scripts/test-integration.sh with E2E=1). Never run `playwright test` directly:
 * the specs create and delete accounts and refuse to start unless the runner set HELIX_TEST_RUN.
 */
export default defineConfig({
  testDir: "tests/e2e",
  // One database and one Redis, and specs that sign people in and out: no parallel files.
  workers: 1,
  fullyParallel: false,
  retries: process.env.CI ? 1 : 0,
  timeout: 45_000,
  expect: { timeout: 10_000 },
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL: process.env.TEST_BASE_URL ?? "http://localhost:3300",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [{
    name: "desktop",
    use: {
      ...devices["Desktop Chrome"],
      viewport: { width: 1360, height: 860 },
      // Calls: a made-up camera and microphone, and no permission prompts (nobody is there to answer them).
      permissions: ["camera", "microphone"],
      launchOptions: { args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", "--auto-select-desktop-capture-source=Entire screen"] },
    },
  }],
});
