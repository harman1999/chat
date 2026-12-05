import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Generated bundles from `npm run build:server`. Linting build output
    // reports on other people's code.
    "dist/**",
    // The integration tests' own build and file storage.
    ".next-test/**",
    // The browser tests' own build, and what a Playwright run leaves behind.
    ".next-e2e/**",
    "test-results/**",
    "playwright-report/**",
    ".tmp-test-storage/**",
  ]),
  {
    // Replies from the API are JSON of a shape the test is checking, so tests read
    // them loosely; `unknown` would need a cast on every line.
    files: ["tests/**/*.ts"],
    rules: { "@typescript-eslint/no-explicit-any": "off" },
  },
]);

export default eslintConfig;
