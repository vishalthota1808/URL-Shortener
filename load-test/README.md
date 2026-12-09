# Load tests

These are internal measurement tools written while building this project. Neither
profile is a product requirement or an acceptance test — they observe the system,
they do not define what it must do.

Two k6 profiles run against the same isolated environment:

| Profile | Question it answers | Command |
|---|---|---|
| `mixed` (default) | Does the whole system behave under a realistic mix? | `./load-test/run.sh` |
| `redirect` | What is the ceiling of the hot redirect path? | `./load-test/run.sh redirect` |

## Prerequisites

- Docker services running (`docker compose up -d postgres redis`)
- `k6` installed

The scripts recreate the `url_shortener_loadtest` database, flush Redis index
`2`, run migrations, build, and start the server on port `3100` with
`EMAIL_PROVIDER=console`. They never touch the dev database or Redis `/0`.
Server logs go to `/tmp/url-shortener-loadtest.log`.

## Mixed profile

A realistic workload: mostly redirects, some link creation, and a little
dashboard traffic, ramped from 20 to 50 virtual users over ~90 seconds.

| Weight | Scenario | Endpoint |
|---:|---|---|
| 45% | Hot redirect | `GET /:code` (one of 3 hot codes) |
| 25% | Long-tail redirect | `GET /:code` (random from 100) |
| 5% | Unknown code | `GET /:code` (fixed pool of 20 missing codes) |
| 10% | Anonymous create | `POST /shorten` |
| 5% | Alias create | `POST /shorten?alias=...` (auth) |
| 10% | Dashboard | random of `GET /links`, `/links/:id/stats`, `/stats/overview` |

Because each iteration sleeps 0.2–1.2 s, this profile measures latency at a
fixed arrival rate. It cannot tell you the server's maximum throughput.

## Redirect profile

A capacity test: no think time, and every virtual user hits the **same** short
code. The code is created in `setup()` and returned to all VUs, so this is
intentionally the hottest possible row.

- Ramp: 10s → 20 VUs, 30s → 50, 30s → 100, 10s → 0.
- `maxRedirects: 0`, so k6 records the `302` instead of following it.
- Tag: `redirect_hot_ceiling`.

If throughput plateaus while VUs keep climbing, that plateau is the current
ceiling. `redirect_hot_ceiling` p95 rising at the same time confirms requests
are queueing, not just running faster.

## Compare with and without Redis

```bash
./load-test/run.sh              # mixed, with Redis
NO_REDIS=1 ./load-test/run.sh   # mixed, without Redis

./load-test/run.sh redirect              # redirect ceiling, with Redis
NO_REDIS=1 ./load-test/run.sh redirect   # redirect ceiling, without Redis
```

With `NO_REDIS=1`, the app points at a dead port, so every cache read/write
fails fast and the request falls back to Postgres.

## Isolated ingestion probe

`drain-probe.ts` measures click ingestion without HTTP or k6: it seeds clicks
straight into Redis, starts only the worker, and samples the list length and row
counts once a second.

```bash
npm run build   # the probe starts dist/workers/clickWorker.js
DB_NAME=url_shortener_loadtest REDIS_URL=redis://localhost:6379/2 \
  npx tsx load-test/drain-probe.ts 200000
```

Add `--sql` to measure `writeClickBatch` with no queue at all:

```bash
DB_NAME=url_shortener_loadtest REDIS_URL=redis://localhost:6379/2 \
  npx tsx load-test/drain-probe.ts --sql 50000
```

The probe refuses to run unless the database is `url_shortener_loadtest` and the
Redis URL ends in `/2`, so it cannot touch the dev database or Redis `/0`.

## Reading the output

k6 groups latency by scenario using the `name` tag:

- `redirect_hot` / `redirect_tail` — mixed-profile redirects
- `redirect_hot_ceiling` — redirect-profile capacity run
- `redirect_404` — expected 404s, not counted as failures
- `shorten_anonymous` / `shorten_alias` — writes, slower
- `links_list` / `link_stats` / `overview` — dashboard reads

Key numbers:

- `http_reqs` — throughput
- `http_req_failed` — should be under 1%
- per-scenario `p(95)` / `p(99)` — tail latency

Note: the `pg` pool defaults to 10 connections. With clicks batched through the
worker, the API pool serves reads and link creation, and the worker writes one
batch at a time, so pool size is not the current click-throughput limiter. It
was a real limiter before clicks left the request path.

Also expect `redirect_hot` to be slower than `redirect_tail`: every hot click
updates the same `links.click_count` row, so concurrent VUs contend on that row
lock, while long-tail clicks spread across many rows.
