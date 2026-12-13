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
(120 s, every 8 s), `PROJECT` (helixload), `OUT`, `ONLY=login` (sign-in phases only), `STEADY_ONLY=1` (an ordinary day: people open the app spread over `OPEN_SPREAD` (300 s), no shared-address sign-in burst, no busy minute, no gateway restart), `BASE` (comma separated: several web processes, each person given one; see `docker-compose.load.yml`, profile `two-web`), `OPENING=separate` (the 9 am rush makes the eight separate requests the app used to open with, instead of one `/bootstrap`). Use `USERS=50 STEADY_SEC=20 PEAK_SEC=20` for a smoke run.

Phases: `PHASES` is a comma list of `core` (the default: everything above), `search`, `upload`, `soak`.

- `search`: seeds `CORPUS` messages (300000) straight into the database, then every person runs
  `SEARCHES` (5) searches, about `SEARCH_THINK_MS` (10000) apart (set it to 1000 for a stress burst): a very common word, a common one, a rare one, and a phrase that is not there.
- `upload`: `UPLOAD_USERS` (100) people upload and re-download a mix of 50 KB, 1 MB and 8 MB files at once,
  then `BIG_UPLOADS` (10) people send `BIG_MB` (20) MB files simultaneously. Reports web memory and failures.
- `soak`: `SOAK_SEC` (600) seconds of mixed traffic (messages every `SOAK_MEAN` seconds, searches,
  uploads, sockets reconnecting). Reports memory trend and whether response times drift (first third vs last third).
  For a real soak use hours, e.g. `PHASES=soak SOAK_SEC=14400`.

Example: `PHASES=search,upload USERS=150 OWNER_PASSWORD=... node tests/load/load.mjs`.

Tear down: `docker compose -p helixload -f docker-compose.prod.yml --env-file .env.production down -v`,
then delete `.env.production`.

## Reading the result

- The load generator runs on the same machine as the stack here, so both compete for CPU; results
  on a dedicated server will be a little better, not worse.
- It bypasses Caddy (TLS and proxying cost a little CPU in production).
- `CPU %` from `docker stats` is per core: 200 % means two cores busy.
- "Delivered" counts, for each message, every other member of the channel who should have got it
  over the socket; anything below 100 % is lost live updates.

## Results on the 2-core host (2026-12-12)

Run on the production machine itself (2 cores, about 4 GB), in a separate stack on spare ports, with the live site watched by a guard that would stop the test if the site stopped answering. Sign-ins spread over the first 4 minutes (a real team does not sign in all in one second).

| | 100 people | 250 people, before the changes below | 250 people, after |
|---|---|---|---|
| Signed in | 100 of 100 | 250 of 250 | 250 of 250 |
| Live connections opened | 100 | 250 | 250 |
| Messages delivered live (steady and busy chat) | 100% | 100% (110 000+ and 200 000+ deliveries) | 100% |
| Sending a message, median | 52 ms | 1.1 s (busy: 31 a second) | 1.0 s |
| Live delivery in the busy minute, median / worst | 48 ms / 0.7 s | 1.5 s / 5.6 s | 1.6 s / 4.6 s |
| Everyone opens the app at once: opening data, median / worst | about 5 s / 8 s | about 12.5 s / 22 s, about 8% of requests timed out | **6.8 s / 9 s, none timed out** |
| Gateway restarted under load: all reconnected | 3.6 s | 5.0 s | 4.6 s |

What limits it: the web app runs on one core per process, and the opening rush (every person asks for the same eight things at once) is CPU-bound. Roughly: **about 100 people is comfortable on this machine, 250 is usable but the first opening is slow, and 1000 needs a bigger machine** (4 or more cores and 8 GB). Two further limits are by design:

- Password hashing is limited to 3 at a time (`server/lib/password.ts`), and extra sign-ins are refused with a 503 and `Retry-After` instead of queueing for ages. On 2 cores that is a few sign-ins a second: 250 people signing in within 60 seconds lost 72 of them to it, and 250 people behind one address, all at the same second, got 68 in and 182 refused. Spread over minutes it is fine, and "keep me signed in" means most people do not sign in again.
- The load test asks for the opening data the way the app now does (one `GET /bootstrap`); `OPENING=separate` asks the eight old requests, to compare.

What the test led to (all in `git log`): the single opening request (`GET /bootstrap`: median 12.5 s to 6.8 s, timeouts gone); presence changes made in place instead of refetching the people list (the load grew with the square of the headcount; the load test does not send presence events, so it does not show this gain); a second web process on the live machine (about 1.5 times the web capacity expected; not load-tested, because that would mean making users on the live site); and a real bug found while building the stack: the Docker gateway crashed at start (Next.js had been pulled into its bundle), which the live site did not show because it runs the gateway from source. A unit test now guards it.

## 1000 people on the same 2-core host (2026-12-13)

Same machine, separate stack on spare ports, one web process, the live site watched by a guard. 1000 accounts, all signed in (spread over 10 minutes) and connected, then 8 minutes of an ordinary day (`PHASES=soak USERS=1000 LOGIN_SPREAD=600 SOAK_SEC=480 SOAK_MEAN=100 SOAK_GENERAL=0.02 CALLS=10 SOAK_PHOTOS=100 SOAK_PHOTO_KB=300 SOAK_PHOTO_EVERY=120`): about 10 messages a second in people's own channels (#general rare), 100 people sending a 300 KB picture about every 2 minutes (each fetched back), small calls, searches, and 5% of connections dropping and returning every 30 seconds.

| | 1000 people |
|---|---|
| Signed in | 1000 of 1000, median 0.7 s |
| Live connections | 1000 of 1000 at the start and the end; opening all at once: median 2 s, slowest 5% over 14 s |
| Messages delivered live | **100%** (616 428 of 616 428), median 65 ms, 95% within 0.33 s |
| Sending a message (5272) | median 74 ms, 95% within 0.36 s |
| Pictures (359 of 300 KB, each fetched back) | all succeeded, median 25 ms up, 18 ms down |
| Searches (about 2 500, small history) | all succeeded, median about 40 ms |
| Connections dropping and returning (228) | all back, median 4 ms |
| Call signalling (15 258 messages) | median 22 ms, 99% within 0.3 s |
| Server load | web 10% of one core on average (peak 60%), gateway 10% (65%), Postgres 16%; memory peak 161 MB web, 93 MB gateway, no growth |

So **1000 people in ordinary use is comfortable on this machine**; the limits are rushes: everyone signing in at once (capped by design, see above) and everyone opening a live connection in the same second.

An earlier run of the same size (`STEADY_ONLY=1`) showed 72% delivery and slow sends, because nearly every message was posted in #general, which reaches all 1000 people (about 5 900 live deliveries a second), and the load generator on the same two cores could not read them fast enough. With #general kept quiet (`SOAK_GENERAL`) delivery was 100%. A real #general is quiet; a company-wide announcement is one message.

What this does not show: the generator shares the machine with the server; one web process (the live site runs two); a small search history (not 300 000 messages, see `PHASES=search`); pictures were uploaded and fetched back, not attached to messages; eight minutes, not hours (`PHASES=soak SOAK_SEC=14400`); and calls are the server's part only (joining and passing connection signals), because the picture and sound go between the browsers. In the run, four groups shared one channel's call (8 people at most), so 314 joins were refused as "full", which is the product limit working; the tool now runs one call per channel.

## The rest of the 1000-person measurement (2026-12-13, same 2-core host, throwaway stack)

Four more runs, with 1000 accounts, then two changes made because of what they showed.

**A 45-minute soak, two web processes, a 310 000-message search history** (`PHASES=soak SOAK_SEC=2700 CALLS=10 SOAK_PHOTOS=100 SOAK_PHOTO_KB=300`): 27 171 messages, all accepted (median 168 ms, 95% within 1.4 s), 99.9997% delivered live (3 172 319 of 3 172 329; median 141 ms); 2 176 pictures of 300 KB, all fetched back; 10 calls at once (37 722 connection signals, median 23 ms); 1 322 dropped connections, all back (median 6 ms); about 14 500 searches over the history, all answered (median 114 ms for a word that matches nothing to 710 ms for a phrase; the slowest 5% took 1 to 4 s). Web and web2 about 13% of a core each, gateway 18%, Postgres 63% on average (peak 149%: search is the heaviest thing). Memory over the 45 minutes: web +4 MB an hour, web2 +14, gateway -2, no leak.

**Everyone opening the app in the same second (1000 people)**, which is where the limits are:

| | Before | With the two changes below |
|---|---|---|
| Opening requests answered "busy" (503) at once | 982 of 1000 (one web process), 956 (two) | 451 of 1000 (one), 304 (two); the rest wait in line |
| The app asking again | once, at once | after the wait it is told, up to 4 times |
| Everyone got the app open | no: 25 to 29% within 100 s | **yes: all 1000; median 44 s, last one 78 s** (one process); median 53 s, last 73 s (two) |
| Postgres | 43 to 112% of a core | 51 to 54% |

What it showed, in order: (1) nearly all opening requests were refused although the machine was half idle, because hundreds of requests asked for the 10 database connections at once, each got a little at a time, and all of them outlasted the 5 seconds a connection may be waited for; (2) asking again after the "busy" answer did not help by itself (it only added load); (3) lining the heaviest reads up at the door (`server/lib/admission.ts`: at most 4 opening requests and 3 searches at a time per web process, the rest in order, turned away only after 30 seconds) made everyone get in, in about 3 minutes for 1000 at once; (4) the profile of one opening then found the workspace's unread count reading every message in the database (143 ms with 340 000 messages, growing with the history) because of how the query was written; counting per channel with the channel's own index takes 0.56 ms (`server/lib/startup-data.ts`), and the rush then took 44 s instead of 117 s. A second web process made no difference on this machine: its two cores were all in use (the load generator included), so the processes only shared them.

**Searching: 1000 people, 5 searches each, within the same minute** (about 100 a second, far beyond real use): before, 72% answered "busy" and the rest took 11 s; with the lane, 76% are answered (each waits about 30 s in line). The database is the limit (Postgres at 132% on average).

**Still open:** a dedicated machine (this one ran the load generator too); more than 45 minutes (a soak of hours); a rush larger than about 1000 people on two cores. At about 6 openings a second the machine opens the app for a thousand people in a few minutes if they all arrive together, and in seconds if they arrive over a quarter of an hour, which is how a company arrives.
