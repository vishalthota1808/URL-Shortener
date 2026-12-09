# 03. Redirect ceiling before the queue (9 December 2026)

**Question:** With the click write still on the request path, what is the
throughput ceiling of the hot redirect?

**Answer:** **~118 req/s at 100 VUs**, with p95 ~919 ms. Throughput plateaus
while latency keeps rising, so the write is capping the request. This is the
number the queue work had to beat.

- **Status:** historical baseline. Superseded by reports 04–06.
- **Report:** 3 of 6.

## Setup

| Item | Value |
|---|---|
| Date | 9 Dec 2026 |
| Tool | k6 v2.4.0 |
| Script | `load-test/redirect.js` |
| Profile | no think time, one hot code; 10s → 20 VUs, 30s → 50, 30s → 100, 10s → 0 (80 s) |
| Redirects | not followed (`maxRedirects: 0`) |
| Tag | `redirect_hot_ceiling` |
| Cache | Redis on; the link is created in `setup()`, which warms the cache |
| Click write | synchronous `recordClick`, still on the request path |
| Environment | Postgres 16 + Redis 7 in Docker, DB `url_shortener_loadtest`, Redis `/2`, server on `:3100`, `EMAIL_PROVIDER=console` |

## Prerequisites

- Docker Postgres + Redis: `docker compose up -d postgres redis`
- `k6` installed
- `npm run build` must succeed (the harness builds and runs `dist/server.js`)

## Method

`./load-test/run.sh redirect` recreates the load-test database, migrates, builds,
starts the server, creates one short code in k6's `setup()`, then ramps virtual
users against that single code. Every redirect hits the same `links` row, which
is the worst case for the `click_count` lock.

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

## Gain vs previous

Not directly comparable: report [01](./01-read-cache-single-endpoint.md) used
10 VUs on one endpoint and got 141.7 req/s with the cache; this profile pushes
to 100 VUs and serves every redirect from cache too. The useful comparison is
that **more VUs did not buy more throughput** — 20 → 100 VUs still lands around
118 req/s.

## What it means

- Throughput **plateaus at ~118 req/s** even as VUs climb from 20 to 100.
- Latency rises with load (≈100 VUs ÷ 118 req/s ≈ 0.85 s), so requests are
  queueing rather than running faster.
- The older single-endpoint test at 10 VUs recorded 112.9 req/s / 88 ms
  ([01](./01-read-cache-single-endpoint.md)). That was already close to this
  ceiling, so extra concurrency mostly adds queue time.
- **This profile alone cannot say what caps it** — the click write, Node, Redis,
  or the load generator. The next experiment removed the awaited Postgres write
  from the request path. If that was the cap, throughput should jump.
- The ceiling to beat: **~118 req/s, p95 ~919 ms at 100 VUs.**

## Limitations

- k6's summary is an average over the whole ramp, not a single steady stage.
  The 80 s run includes ramp-up; a constant-VU profile (`capacity.js`) gives
  cleaner per-concurrency numbers.
- One run. No repeat to estimate variance.
- Single machine: k6, app, Postgres and Redis share CPU, so the "ceiling" is a
  property of this box.
- The point of the profile is row contention; results for dispersed links (the
  mixed profile's long tail) are better and not measured here.

## Reproduce

```bash
docker compose up -d postgres redis
./load-test/run.sh redirect
```

## What came next

- [04 — queue without batching](./04-queue-without-batching.md): removing the
  awaited write lifted redirects to **8,674 req/s**, but the worker wrote only
  ~141 clicks/s and a 684k backlog formed.
- [05 — batched writes](./05-batched-writes-bullmq.md): batching raised the
  worker to ~3.8k clicks/s and the queue drained.
- [06 — Redis list transport](./06-redis-list-transport.md): the current design,
  ~10k req/s end-to-end.
