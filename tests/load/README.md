# Load test

Simulates a workspace of real people: they sign in, connect to the live gateway, open the app
all at once, chat at a steady pace and then at a busy one, and the gateway is restarted under them
(a deploy). It reports response times, whether every message reached every recipient, how long
delivery took, and what the server used (CPU, memory, database connections).

Not part of `npm test` or CI: it needs a production stack and takes about 12 minutes.

## Run it

```
# 1. A production stack on spare ports (build takes a while the first time)
./scripts/setup-production.sh --yes --domain localhost --workspace "Load Test" \
  --owner-name "Load Owner" --owner-email owner@load.test --owner-password "load-owner-password-1" \
  --http-port 8080 --https-port 8443 --project helixload

# 2. Publish the app and gateway on loopback (ports 13000 and 13101, so each simulated person can have their own address)
docker compose -p helixload -f docker-compose.prod.yml -f tests/load/docker-compose.load.yml \
  --env-file .env.production up -d

# 3. Go
OWNER_PASSWORD="load-owner-password-1" OUT=/tmp/load.json node tests/load/load.mjs
```

Settings (environment variables): `USERS` (500), `CHANNELS` (10), `LOGIN_SPREAD` (120 s),
`STEADY_SEC` / `STEADY_MEAN` (180 s, one message per person every 30 s), `PEAK_SEC` / `PEAK_MEAN`
(120 s, every 8 s), `PROJECT` (helixload), `OUT`, `ONLY=login` (sign-in phases only). Use `USERS=50 STEADY_SEC=20 PEAK_SEC=20` for a smoke run.

Tear down: `docker compose -p helixload -f docker-compose.prod.yml --env-file .env.production down -v`,
then delete `.env.production`.

## Reading the result

- The load generator runs on the same machine as the stack here, so both compete for CPU; results
  on a dedicated server will be a little better, not worse.
- It bypasses Caddy (TLS and proxying cost a little CPU in production).
- `CPU %` from `docker stats` is per core: 200 % means two cores busy.
- "Delivered" counts, for each message, every other member of the channel who should have got it
  over the socket; anything below 100 % is lost live updates.
