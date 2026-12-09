# Mixed Load Test Results

Comparison of the mixed workload with Redis caching enabled vs. Redis
unavailable (app falling back to Postgres).

- **Date:** 8 December 2026
- **Tool:** k6 v2.4.0
- **Script:** `load-test/mixed.js`
- **Profile:** ramp `10s → 20 VUs`, hold `60s → 50 VUs`, ramp `20s → 0` (~90s)
- **Think time:** `sleep(0.2–1.2s)` between iterations
- **Redirects:** not followed (`maxRedirects: 0`)
- **Environment:** Postgres 16 + Redis 7 in Docker; isolated DB
  `url_shortener_loadtest`, Redis index `/2`, server on port `3100`,
  `EMAIL_PROVIDER=console`

## Workload mix

| Weight | Scenario | Endpoint |
|---:|---|---|
| 45% | Hot redirect | `GET /:code` (one of 3 hot codes) |
| 25% | Long-tail redirect | `GET /:code` (random from 100) |
| 5% | Unknown code | `GET /:code` (fixed pool of 20 missing codes) |
| 10% | Anonymous create | `POST /shorten` |
| 5% | Alias create | `POST /shorten?alias=...` (auth) |
| 10% | Dashboard | random of `GET /links`, `/links/:id/stats`, `/stats/overview` |

## Overall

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

## Per-scenario (avg / p95)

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

## Interpretation

**At 50 VUs, this workload is write-bound — Redis does not help here.**

- Every redirect runs `recordClick`, which does one atomic statement:
  `INSERT INTO clicks` plus `UPDATE links SET click_count = click_count + 1`.
  All clicks for a hot code contend on the same `links.click_count` row lock.
- The cache saves a `SELECT` worth roughly 1 ms, while a Redis round trip costs
  roughly 1–2 ms. Net effect is ~zero, and the no-Redis run was marginally
  faster across the board.
- The app degraded correctly without Redis: 0% failures, all thresholds passed,
  every request served from Postgres.

**Run-to-run variance is high on the hot path.** Three Redis-on runs produced
`redirect_hot` p95 of 32 ms, 79 ms, and 34 ms. That spread is consistent with
lock contention on the hot row, not with the cache itself. Treat small deltas
between runs as noise.

**Contrast with the first load test** (`load-test1.md`): a single endpoint at
10 VUs showed a clear Redis win (+25.5% throughput, avg 88.2 ms → 70.3 ms).
At low concurrency the saved read matters; at high concurrency with writes, the
click write dominates.

## Implications

To make the cache benefit visible at higher concurrency, reduce the write cost:

1. **Buffer clicks in Redis** and batch-flush to Postgres (the planned queue +
   worker design in `AGENTS.md`). This removes the per-request row lock.
2. **Increase the `pg` pool size** (currently the default 10).
3. **Test at lower VUs (10–20)** to isolate the read-cache effect.

## Reproduce

```bash
docker compose up -d postgres redis

./load-test/run.sh              # with Redis
NO_REDIS=1 ./load-test/run.sh   # without Redis (dead port → Postgres fallback)
```

`run.sh` recreates the loadtest database, flushes Redis `/2`, migrates, builds,
starts the server on `:3100`, seeds a verified user, runs k6, then stops the
server. Server logs go to `/tmp/url-shortener-loadtest.log`. Dev DB and Redis
`/0` are never touched.
