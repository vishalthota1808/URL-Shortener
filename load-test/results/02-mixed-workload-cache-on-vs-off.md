# 02. Mixed workload, cache on vs off (8 December 2026)

**Question:** With a realistic mix of traffic, does the Redis read cache still
help?

**Answer:** No, not at this load. At 50 VUs the workload is **write-bound**, and
the no-Redis run was marginally faster (42.30 vs 42.01 req/s, +0.7% — noise).
The cache saves a read that isn't the bottleneck.

- **Status:** historical. It motivated moving the click write off the request
  path (built in report 04).
- **Report:** 2 of 6.

## Setup

| Item | Value |
|---|---|
| Date | 8 Dec 2026 |
| Tool | k6 v2.4.0 |
| Script | `load-test/mixed.js` |
| Profile | ramp `10s → 20 VUs`, hold `60s → 50 VUs`, ramp `20s → 0` (~90s) |
| Think time | `sleep(0.2–1.2 s)` between iterations |
| Redirects | not followed (`maxRedirects: 0`) |
| Variables | Redis on vs Redis unavailable (dead port → Postgres fallback) |
| Environment | Postgres 16 + Redis 7 in Docker, DB `url_shortener_loadtest`, Redis `/2`, server on `:3100`, `EMAIL_PROVIDER=console` |

## Prerequisites

- Docker Postgres + Redis: `docker compose up -d postgres redis`
- `k6` installed
- The harness recreates the database and seeds a verified user; see
  [`../README.md`](../README.md)

## Method

```bash
./load-test/run.sh              # with Redis
NO_REDIS=1 ./load-test/run.sh   # without Redis
```

`NO_REDIS=1` points the app at a dead Redis port, so every cache command fails
fast and the redirect falls back to Postgres. `run.sh` recreates the load-test
DB, flushes Redis `/2`, migrates, builds, starts the server, seeds data, runs k6,
then stops the server.

## Workload mix

| Weight | Scenario | Endpoint |
|---:|---|---|
| 45% | Hot redirect | `GET /:code` (one of 3 hot codes) |
| 25% | Long-tail redirect | `GET /:code` (random from 100) |
| 5% | Unknown code | `GET /:code` (fixed pool of 20 missing codes) |
| 10% | Anonymous create | `POST /shorten` |
| 5% | Alias create | `POST /shorten?alias=...` (auth) |
| 10% | Dashboard | random of `GET /links`, `/links/:id/stats`, `/stats/overview` |

## Results

### Overall

| Metric | With Redis | Without Redis | Change |
|---|---:|---:|---:|
| Throughput (`http_reqs`) | 42.01 req/s | 42.30 req/s | +0.7% |
| Requests | 3,851 | 3,874 | — |
| Checks passed | 100% (3,751) | 100% (3,774) | — |
| Failed requests | 0.00% | 0.00% | — |
| Avg latency | 16.09 ms | 14.67 ms | -8.8% |
| Median latency | 13.82 ms | 13.97 ms | +1.1% |
| p90 latency | 20.41 ms | 19.48 ms | -4.6% |
| p95 latency | 29.37 ms | 23.61 ms | -19.6% |
| Max latency | 186.7 ms | 125.58 ms | -32.7% |

All 13 thresholds passed in both runs (per-scenario p95 targets and
`http_req_failed < 1%`).

### Per scenario (avg / p95)

| Scenario | With Redis | Without Redis | p95 change |
|---|---:|---:|---:|
| `redirect_hot` | 18.33 / 34.20 ms | 17.33 / 27.55 ms | -19% |
| `redirect_tail` | 17.39 / 34.71 ms | 16.70 / 23.03 ms | -34% |
| `redirect_404` | 4.35 / 9.13 ms | 4.27 / 5.80 ms | -36% |
| `shorten_anonymous` | 17.84 / 25.79 ms | 13.79 / 18.34 ms | -29% |
| `shorten_alias` | 18.96 / 30.69 ms | 15.39 / 21.85 ms | -29% |
| `links_list` | 6.32 / 8.59 ms | 5.98 / 7.92 ms | -8% |
| `link_stats` | 4.92 / 6.74 ms | 4.68 / 6.41 ms | -5% |
| `overview` | 5.11 / 6.35 ms | 4.73 / 6.15 ms | -3% |

## Gain vs previous

[01](./01-read-cache-single-endpoint.md) measured a single redirect at 10 VUs:
**+25.5% throughput** with Redis. Here, with writes in the mix at 50 VUs, the
gain is **~0%**. These are different workloads, so this is not a contradiction:
the cache's benefit is hidden once the click write is the bottleneck.

## What it means

- **At 50 VUs, this workload is write-bound.** Every redirect runs
  `recordClick`, one atomic statement: `INSERT INTO clicks` plus
  `UPDATE links SET click_count = click_count + 1`. All clicks for a hot code
  contend on the same `links.click_count` row lock.
- The cache saves a `SELECT` worth roughly 1 ms, while a Redis round trip costs
  roughly 1–2 ms. The net effect is ~zero, and the no-Redis run was marginally
  faster.
- The app degraded correctly without Redis: **0% failures**, all thresholds
  passed, every request served from Postgres.
- At the time, the next step was "buffer clicks in Redis and batch-flush". That
  queue was built later (report [04](./04-queue-without-batching.md)); batching
  followed in [05](./05-batched-writes-bullmq.md).

## Limitations

- **This profile is generator-bound at ~42 req/s** (50 VUs with think time), so
  it cannot measure a throughput ceiling. It shows behaviour, not capacity.
- **Run-to-run variance is high on the hot path.** Three Redis-on runs produced
  `redirect_hot` p95 of 32 ms, 79 ms and 34 ms — consistent with lock
  contention, not with the cache. Treat small deltas as noise.
- Single machine; app, Postgres, Redis and k6 share CPU.
- One run per configuration; no p99 was recorded.

## Reproduce

```bash
docker compose up -d postgres redis

./load-test/run.sh              # with Redis
NO_REDIS=1 ./load-test/run.sh   # without Redis
```

## What came next

[03 — redirect ceiling before the queue](./03-pre-queue-redirect-ceiling.md)
measured the hot path without think time to find the cap that the write-bound
mixed run hinted at.
