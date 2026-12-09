# Hot-redirect ceiling (baseline)

Purpose: find the ceiling of `GET /:code` **before** moving click writes to a
queue. This is the number the queue work has to beat.

- **Date:** 9 December 2026
- **Tool:** k6 v2.4.0
- **Script:** `load-test/redirect.js`
- **Command:** `./load-test/run.sh redirect`
- **Profile:** no think time, one hot code; 10s → 20 VUs, 30s → 50, 30s → 100,
  10s → 0 (80s total)
- **Environment:** Postgres 16 + Redis 7 in Docker, DB `url_shortener_loadtest`,
  Redis `/2`, server on `:3100`, `EMAIL_PROVIDER=console`
- **Caching:** Redis on. The link is created in `setup()`, which warms the cache,
  so every redirect is a cache hit.

## Results

| Metric | Value |
|---|---:|
| Throughput | 118.38 req/s |
| Redirects served | 9,474 |
| Checks passed | 100% (9,474) |
| Failed requests | 0.00% |
| Avg latency | 411.1 ms |
| Median latency | 308.7 ms |
| p90 latency | 847.6 ms |
| p95 latency | 919.0 ms |
| p99 latency | 1.07 s |
| Max latency | 1.35 s |

## Interpretation

- Throughput **plateaus at ~118 req/s** even as VUs climb from 20 to 100.
- Latency rises with load (≈100 VUs ÷ 118 req/s ≈ 0.85 s), so requests are
  queueing rather than running faster.
- The older single-endpoint test at 10 VUs recorded 112.9 req/s / 88 ms
  (`load-test1.md`). That was already close to this ceiling — more VUs do not
  buy more throughput.
- This profile alone cannot say **what** caps it: the click write, Node, Redis,
  or the load generator. Step 1 (move the write to a worker) is the experiment:
  if the awaited Postgres write is the cap, removing it from the request path
  should lift throughput.
- The ceiling to beat: **~118 req/s, p95 ~919 ms at 100 VUs**.

## Next

1. Step 1: queue + worker (`enqueue` + one job per processor call). Re-run this
   profile.
2. Step 2: batch the writes. Re-run again and compare.
