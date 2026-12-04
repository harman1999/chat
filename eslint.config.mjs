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
    // Generated bundles from `npm run build:server`; linting build output reports on other people's code.
    "dist/**",
    // Generated bundles from `npm run build:server`. Linting build output
    // reports on other people's code.
    "dist/**",
  ]),
]);

export default eslintConfig;
