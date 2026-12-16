# Load test on rented machines

For a company of about 1400 (the test has run to 1000 on this project's own 2-core host: `tests/load/README.md`). A few hours on two rented
machines is a few dollars: this is how to do it, what to run, and how to read the answer. **None of it touches the live site, and nothing in it
should ever be pointed at the live site** (the test creates thousands of accounts and messages).

> Status: the kit (the compose file, the load tool, the lane settings) is tested on one machine. The commands below for two machines
> (`DOCKER_HOST=ssh://…`, `LOAD_BIND`) have **not** been run end to end, because that needs a rented machine; expect to correct a detail
> or two the first time, and note it here.

## What to rent (two machines, same provider and region, same private network)

| | Server (S) | Load generator (G) |
|---|---|---|
| Runs | the app: web processes, gateway, Postgres, Redis | the simulated people (`tests/load/load.mjs`) |
| Size | **8 vCPU, 16 GB or more**, dedicated CPU if offered | 4 vCPU, 8 GB |
| System | Ubuntu 24.04, Docker | Ubuntu 24.04, Node 22 |

Why two: on one machine the generator takes CPU from the server, and the 2-core results were pessimistic for that reason.
Prices change; check the provider's page on the day. In December 2026 an 8-vCPU, 32 GB dedicated-CPU server was about
$0.22–0.25 an hour at Hetzner ([price list](https://www.hetzner.com/cloud/general-purpose), [CCX33](https://sparecores.com/server/hcloud/ccx33),
[price adjustment](https://docs.hetzner.com/general/infrastructure-and-availability/price-adjustment/)) and about $0.35 an hour for a
comparable 8 vCPU, 32 GB droplet at DigitalOcean; a 4-vCPU generator is about half of that. **Two machines for 10 hours is roughly $5 to $8**,
so a $40 budget is far more than needed. Set a billing alert first, and **delete both machines when finished** (most providers bill a stopped
machine too).

## Set up (about 20 minutes)

1. Create S and G. Give G an SSH key that can log in to S (`ssh-keygen` on G, put the public key in S's `authorized_keys`). Note S's **private** address (`PRIV`).
   Firewall: S accepts ports 13000–13004 and 13101 **only from G's private address**, and SSH only from you and G. Nothing is open to the internet except SSH.
2. On both: `curl -fsSL https://get.docker.com | sh`. On G also Node 22 (`curl -fsSL https://deb.nodesource.com/setup_22.x | sudo bash - && sudo apt-get install -y nodejs`).
3. Copy the repository to both (from the machine that has it; there is no remote to clone from): `rsync -az --exclude node_modules --exclude .next --exclude .git ./ root@S:/opt/helix/` and the same to G. On G: `cd /opt/helix && npm ci --omit=dev --ignore-scripts`.
4. On S, build the throwaway stack (this takes 5 to 10 minutes; use any host name, it is never public):
   ```
   cd /opt/helix
   ./scripts/setup-production.sh --yes --domain localhost --workspace "Load Test" --owner-name "Load Owner" \
     --owner-email owner@load.test --owner-password "load-owner-password-1" --http-port 8080 --https-port 8443 --project helixload
   LOAD_BIND=PRIV docker compose -p helixload -f docker-compose.prod.yml -f tests/load/docker-compose.load.yml \
     --env-file .env.production --profile four-web up -d
   ```
   `four-web` starts four web processes (one per two cores is a good start; stop some with `docker stop helixload-web3-1 helixload-web4-1` to compare).
   To change the lane sizes (README → When the server is busy), put `LANE_OPEN=8` and `LANE_SEARCH=6` in `.env.production` and run the same `up -d` again.
5. On G, point the Docker command line at S so the tool can read its statistics and restart its gateway, then run (replace `PRIV`):
   ```
   export DOCKER_HOST=ssh://root@PRIV
   export OWNER_PASSWORD="load-owner-password-1" WS_URL=ws://PRIV:13101 PROJECT=helixload SOAK_GENERAL=0.02
   export BASE=http://PRIV:13000,http://PRIV:13002,http://PRIV:13003,http://PRIV:13004
   ```

## What to run (G), in this order

Each prints a report and writes `OUT=…json`. Copy the reports back before deleting anything.

| Run | Command (after the exports above) | About |
|---|---|---|
| 1. An ordinary working day, 1400 people | `USERS=1400 LOGIN_SPREAD=600 PHASES=soak SOAK_SEC=900 SOAK_MEAN=100 CALLS=10 SOAK_PHOTOS=140 SOAK_PHOTO_KB=300 SOAK_PHOTO_EVERY=120 node tests/load/load.mjs` | 35 min |
| 2. The whole company opens the app at once | `USERS=1400 LOGIN_SPREAD=300 STEADY_SEC=30 STEADY_MEAN=100 PEAK_SEC=20 PEAK_MEAN=100 node tests/load/load.mjs` | 20 min |
| 3. The same with bigger lanes | add `LANE_OPEN=8 LANE_SEARCH=6` to S (step 4), then run 2 again | 20 min |
| 4. Search over a real history | `USERS=1400 PHASES=search CORPUS=300000 node tests/load/load.mjs` (then again with `SEARCH_THINK_MS=30000`, a realistic pace) | 20 min each |
| 5. A long day | `USERS=1400 LOGIN_SPREAD=600 PHASES=soak SOAK_SEC=7200 SOAK_MEAN=100 CALLS=10 node tests/load/load.mjs` | 2.5 hours |
| 6. Headroom | repeat 1 with `USERS=2000`, then `USERS=2800` | 40 min each |

Before run 2, mark everyone as caught up the way real people are (in the 2-core run an unread backlog made the opening much dearer than it is for real people):
`docker exec helixload-postgres-1 psql -U helix -d helix -Atc "UPDATE channel_members SET last_read_at = now()"` (through `DOCKER_HOST`, from G).

## Reading the result

- **Good:** nothing refused except by design (sign-ins in a storm), 100% of messages delivered live, sending a message under half a second at the median, memory flat.
- **The opening rush** is the hard case: "person has the app open" in the report is how long until each of the 1400 had everything. On the 2-core host it was a median of 44 s for 1000 arriving in the same second. A company does not arrive in the same second (a quarter of an hour is normal), so also read run 1.
- **Where it levels off:** if the web processes sit near 100% of a core, add processes or raise `LANE_OPEN`; if Postgres does, that is the limit (more cores or a bigger machine for the database, or a read replica; see the README). Note which and write it in `tests/load/README.md`.

## What size to buy for the company

From the 2-core measurements (not yet confirmed on larger machines): 1000 people in ordinary use used a small part of two cores, and the heavy moments were the opening rush and searching. For about 1400 people **4 vCPU and 8 GB** (two web processes, `LANE_OPEN` 6–8) is the likely comfortable size and **8 vCPU, 16 GB** is generous; run 1 and 2 above are how to confirm it before buying.

## Afterwards

Delete both machines and the firewall rules; remove `.env.production` and the Docker volumes (`docker compose -p helixload … down -v`) if the machines are kept. Nothing from this exercise
should remain reachable from the internet.
