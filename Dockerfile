# syntax=docker/dockerfile:1

# One image, several entrypoints: the web server, the WebSocket gateway, the
# migration runner and the operator tools. They share a codebase and differ only
# in the command, so building several images would mean keeping several things in
# step for no gain.

# --- dependencies ----------------------------------------------------------
FROM node:22-alpine@sha256:2dcba0c1231f6aeb65339ab6c76a46f4c1e5f697de5a48243abdcbf50edbc498 AS deps
WORKDIR /app
COPY package.json package-lock.json ./
# `npm ci` from the lockfile — a build must not resolve a different tree than
# the one that was tested.
RUN npm ci

# --- build -----------------------------------------------------------------
FROM node:22-alpine@sha256:2dcba0c1231f6aeb65339ab6c76a46f4c1e5f697de5a48243abdcbf50edbc498 AS build
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .

# NEXT_PUBLIC_* values are inlined into the browser bundle at build time, so they
# are build arguments rather than runtime environment. The page policy
# (src/lib/csp.ts) also reads NEXT_PUBLIC_WS_URL to allow the socket connection.
ARG NEXT_PUBLIC_API_URL=/api/v1
ARG NEXT_PUBLIC_WS_URL
ENV NEXT_PUBLIC_API_URL=$NEXT_PUBLIC_API_URL \
    NEXT_PUBLIC_WS_URL=$NEXT_PUBLIC_WS_URL \
    NEXT_PUBLIC_USE_MOCK=false \
    NEXT_OUTPUT=standalone \
    NEXT_TELEMETRY_DISABLED=1
# The web app fetches its fonts from Google while building, so this step needs
# internet access. Production secrets are NOT needed here: they are read when the
# server starts, and a start with unsafe ones is refused.
RUN npm run build && npm run build:server

# --- runtime ---------------------------------------------------------------
FROM node:22-alpine@sha256:2dcba0c1231f6aeb65339ab6c76a46f4c1e5f697de5a48243abdcbf50edbc498 AS runtime
WORKDIR /app

ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    # Already baked into the browser bundle at build time; set again so the start-up
    # check (server/lib/production-check.ts) sees it instead of warning about fixtures.
    NEXT_PUBLIC_USE_MOCK=false \
    PORT=3000 \
    # Next's standalone server binds to $HOSTNAME, which Docker sets to the
    # container id — unreachable from outside. Listen on every interface.
    HOSTNAME=0.0.0.0

# Never root. `node` exists in the base image with uid 1000.
RUN mkdir -p /app/.storage && chown -R node:node /app

# The app starts with `node` alone; npm/npx (shipped in the base image) are never run here, and a scan of the image
# (docs/security-scan.md) found all its known-vulnerable packages inside npm. Removing them removes those findings and a tool an intruder could use.
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack

# The standalone output carries only the dependencies actually reached, so the
# runtime image does not need node_modules at all.
COPY --from=build --chown=node:node /app/.next/standalone ./
COPY --from=build --chown=node:node /app/.next/static ./.next/static
COPY --from=build --chown=node:node /app/public ./public

# The gateway, migration runner and operator tools are bundled to plain
# JavaScript at build time, so the runtime needs no TypeScript loader and no
# compiler on the production path. `dist/db/migrations` travels with them — the
# runner reads the .sql files relative to its own location.
COPY --from=build --chown=node:node /app/dist ./dist

USER node
EXPOSE 3000 3101

# Liveness only: a readiness check here would restart a healthy process during
# a database blip, which is the orchestrator's job to handle differently.
HEALTHCHECK --interval=15s --timeout=3s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/v1/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "server.js"]
