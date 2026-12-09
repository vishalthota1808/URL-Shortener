# Load tests

These are internal measurement tools written while building this project. They
are not product requirements or acceptance tests — they observe the system, they
do not define what it must do. `mixed.js` in particular is a realism probe, not a
throughput target.

## Current capacity (final, one box)

| Layer | Number |
|---|---:|
| Hot redirect, Redis list transport (10 Dec 2026, median of 6) | **~21,000 req/s** (range 20,212–22,954), avg 2.2 ms, p95 ~4 ms |
| Hot redirect, 9 Dec 2026 session (same code, slower machine state) | ~10,009 req/s (9,286 / 10,009 / 11,124), p95 ~8 ms |
| Click ingestion, worker isolated (200k backlog) | **~18,250 clicks/s** (peak 19,500) |
| Direct batched SQL, no queue | ~26,500 rows/s |
| Redirect with Redis down / queue off | ~111 req/s, 0% failures |
| Mixed profile (generator-bound probe) | 42.3 req/s |

The two redirect rows are the same code on the same laptop on different days. The
difference is machine state (power profile, clocks, background load), not a code
change — see "Why 9 Dec measured 10k" in the report.

Details and caveats: [results/06-redis-list-transport.md](results/06-redis-list-transport.md).

## The journey

| # | Report | Question | Headline |
|---|---|---|---|
| 1 | [Read cache vs Postgres](results/01-read-cache-single-endpoint.md) | Does caching help one redirect? | 112.9 → 141.7 req/s (+25.5%) at 10 VUs |
| 2 | [Mixed, cache on vs off](results/02-mixed-workload-cache-on-vs-off.md) | Does it help a realistic mix? | No: ~42 req/s either way; workload is write-bound |
| 3 | [Pre-queue ceiling](results/03-pre-queue-redirect-ceiling.md) | What caps the hot redirect? | ~118 req/s, p95 919 ms |
| 4 | [Queue without batching](results/04-queue-without-batching.md) | Is the click write the cap? | 8,674 req/s, but worker ~141/s and a 684k backlog |
| 5 | [Batched writes (BullMQ)](results/05-batched-writes-bullmq.md) | Can batching fix the worker? | 141 → 3,792 clicks/s; queue drains; 2,860 req/s end-to-end |
| 6 | [Redis list transport](results/06-redis-list-transport.md) | Is BullMQ the remaining cap? | **~21,000 req/s final; 18,250 clicks/s; limit is Postgres** |

Each report is self-contained: setup, prerequisites, method, results, gain vs
the previous report, limitations, and reproduce commands.

## Prerequisites

- Docker running, with the services up: `docker compose up -d postgres redis`
- `k6` installed (the scripts are plain JS because k6 has its own runtime)
- Node + dependencies installed, and `npm run build` succeeds for the harness
  and the drain probe (both run `dist/`)

## Profiles

All profiles run against the same isolated environment (see below).

| Profile | Question | Command |
|---|---|---|
| `mixed` (default) | Does the whole system behave under a realistic mix? | `./load-test/run.sh` |
| `redirect` | What is the ceiling of the hot redirect path? | `./load-test/run.sh redirect` |
| `capacity` | What is throughput at fixed concurrency stages? | `./load-test/run.sh capacity` |

### Mixed

Mostly redirects, some link creation, a little dashboard traffic, ramped from 20
to 50 VUs over ~90 s.

| Weight | Scenario | Endpoint |
|---:|---|---|
| 45% | Hot redirect | `GET /:code` (one of 3 hot codes) |
| 25% | Long-tail redirect | `GET /:code` (random from 100) |
| 5% | Unknown code | `GET /:code` (fixed pool of 20 missing codes) |
| 10% | Anonymous create | `POST /shorten` |
| 5% | Alias create | `POST /shorten?alias=...` (auth) |
| 10% | Dashboard | random of `GET /links`, `/links/:id/stats`, `/stats/overview` |

Each iteration sleeps 0.2–1.2 s, so the profile is **generator-bound at ~42
req/s**. It measures behaviour and latency at a fixed arrival rate, not maximum
throughput.

### Redirect

No think time; every VU hits the **same** short code, created in k6's `setup()`
(which warms the cache). Ramp: 10s → 20 VUs, 30s → 50, 30s → 100, 10s → 0.
`maxRedirects: 0`, so k6 records the 302 instead of following it. Tag:
`redirect_hot_ceiling`.

If throughput plateaus while VUs keep climbing, that plateau is the ceiling;
p95 rising at the same time confirms requests are queueing.

### Capacity

A steady-state variant: holds one constant concurrency per run instead of
ramping, so each summary is one concurrency level. `run.sh capacity` runs the
stages in `CAPACITY_VUS` (default `100 200 300`), each for `STAGE_DURATION`
(default `40s`). Tag per stage: `capacity_<VUs>`.

```bash
CAPACITY_VUS="100 200" STAGE_DURATION=60s DRAIN_TIMEOUT_SECONDS=600 \
  ./load-test/run.sh capacity
```

Thresholds are deliberately loose (`http_req_failed < 5%`, p95 < 10 s) so a slow
stage still reports its numbers instead of aborting.

## Compare with and without Redis

```bash
./load-test/run.sh                       # with Redis
NO_REDIS=1 ./load-test/run.sh            # without Redis

./load-test/run.sh redirect
NO_REDIS=1 ./load-test/run.sh redirect
```

With `NO_REDIS=1` the app points at a dead port, so cache and queue commands fail
fast and the redirect falls back to writing the click synchronously.

## Isolated ingestion probe

`drain-probe.ts` measures click ingestion without HTTP or k6: it seeds clicks
straight into Redis, starts only the worker, and samples the list length and row
counts once per second. It refuses to run unless the database is
`url_shortener_loadtest` and the Redis URL ends in `/2`.

```bash
npm run build

DB_NAME=url_shortener_loadtest REDIS_URL=redis://localhost:6379/2 \
  npx tsx load-test/drain-probe.ts 200000        # worker drain

DB_NAME=url_shortener_loadtest REDIS_URL=redis://localhost:6379/2 \
  npx tsx load-test/drain-probe.ts --sql 50000   # writeClickBatch only
```

## Reading the output

k6 groups latency by scenario using the `name` tag:

- `redirect_hot` / `redirect_tail` — mixed-profile redirects
- `redirect_hot_ceiling` — redirect-profile capacity run
- `capacity_<VUs>` — steady-state capacity stages
- `redirect_404` — expected 404s, not counted as failures
- `shorten_anonymous` / `shorten_alias` — writes, slower
- `links_list` / `link_stats` / `overview` — dashboard reads

Key numbers:

- `http_reqs` — throughput
- `http_req_failed` — should be under 1%
- per-scenario `p(95)` / `p(99)` — tail latency

After k6, `run.sh` reports `LLEN clicks:queue`, waits for it to empty (up to
`DRAIN_TIMEOUT_SECONDS`, default 120), sleeps briefly so the in-flight batch
commits, then prints `COUNT(clicks)` and `SUM(links.click_count)`. On a healthy
run those two numbers are equal and the queue is 0.

## Isolation and safety

- The harness recreates `url_shortener_loadtest`, flushes **Redis index `/2`**,
  runs migrations, builds, and starts the server on port `3100` with
  `EMAIL_PROVIDER=console`.
- It never touches the dev database or Redis `/0`.
- Server logs: `/tmp/url-shortener-loadtest.log`.
- Worker logs: `/tmp/url-shortener-click-worker.log`.
- `seed.ts` writes `load-test/.env.seed` (gitignored) with the token and link id
  `run.sh` feeds to k6.
- `npm run build` removes `dist/` first, so a stale build cannot be measured.

## Layout

```
load-test/
  README.md            this file
  run.sh               orchestration + queue drain + click totals
  mixed.js             k6: realistic mix (realism probe)
  redirect.js          k6: hot-redirect ramp (capacity)
  capacity.js          k6: steady-state concurrency stages
  seed.ts              creates a verified user + link for k6
  drain-probe.ts       isolated worker / SQL probe
  results/             the six measurement reports (01–06)
  .env.seed            generated by seed.ts, gitignored
```
