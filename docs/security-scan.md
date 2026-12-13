# Automated security scans (2026-12-13)

Not a penetration test (`docs/pentest-brief.md` is the brief for that: a person trying to get in, which no scanner replaces). These are the
free automated checks, run on a copy, never on the live site. Tools were used by their image digest so the run can be repeated.

| Check | Tool | Result |
|---|---|---|
| Known-vulnerable packages in the shipped dependencies | `npm audit --omit=dev` | **0** |
| Known-vulnerable packages in the built image (HIGH/CRITICAL) | Trivy (`aquasec/trivy@sha256:6c905f47…`) | 35 findings, **all inside npm, which the base Node image ships and the app never runs** (`/usr/local/lib/node_modules/npm`: tar, brace-expansion, cross-spawn, picomatch, pacote, ip-address, sigstore). Fixed by removing npm/npx/corepack from the runtime image (`Dockerfile`); re-scan: **0** (Alpine and Node packages). |
| Secrets in the whole git history (223 commits) | Gitleaks (`zricethezav/gitleaks@sha256:c00b6bd0…`) | 8 hits, **all test fixtures or false positives**: a fake key header in a DLP test, made-up passwords and secrets in `tests/preflight.sh`, `tests/unit/push.test.ts`, `tests/unit/production-check.test.ts`, and a date calculation in `scripts/preflight.sh`. No real credential. |
| Web application, passive scan of the production build (63 rules) | OWASP ZAP baseline (`zaproxy/zap-stable@sha256:d0fa70b1…`) | **0 failures**, 63 passed, 5 informational notes (no content type on a redirect, "non-storable content" on pages meant not to be cached, a modern-web-app note, a missing optional `Cross-Origin-Embedder-Policy` header). |

## What this does not cover

- ZAP saw only what an **unauthenticated** visitor can reach (the sign-in page and redirects). It did not sign in, so the API behind the sign-in, access control between people and workspaces, and injection into those endpoints were **not** scanned; the integration tests (`tests/integration/security*.test.ts` and others) cover many of those by hand-written cases.
- No active attack scan (ZAP's full scan) and no business-logic testing.
- The mobile and desktop apps, the Caddy host configuration and the real network were not scanned.

The independent human test is still the item that finds what these cannot.
