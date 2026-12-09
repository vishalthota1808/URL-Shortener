# 01. Read cache vs Postgres on one redirect (7–8 December 2026)

**Question:** Does caching the resolved link in Redis make a single redirect
faster at low concurrency?

**Answer:** Yes, modestly — **112.9 → 141.7 req/s (+25.5%)** and ~20% lower
latency at 10 VUs. The remaining cost is the click write to Postgres, which was
still on the request path.

- **Status:** historical. The read cache is still in the code, but report 02
  shows it stops mattering once the click write dominates.
- **Report:** 1 of 6.

## Setup

| Item | Baseline | With Redis |
|---|---|---|
| Date | 7 Dec 2026 | 8 Dec 2026 |
| Tool | k6 | k6 |
| Load | 10 VUs for 30 s | 10 VUs for 30 s |
| Endpoint | `GET /TqHYCcr` | `GET /Krbv08C` |
| Read cache | none | `resolveLink` read-through cache in Redis |
| Click write | synchronous `recordClick` | synchronous `recordClick` |
| Environment | Postgres 16 + Redis 7 in Docker, isolated load-test DB | same |

Both runs used a single link and did not follow the redirect.

## Prerequisites

- Docker Postgres + Redis: `docker compose up -d postgres redis`
- `k6` installed
- A migrated load-test database with one seeded short link (see
  [`../README.md`](../README.md))

## Method

Each run sent one request per iteration against a single short code, 10 virtual
users, 30 seconds. The only variable was whether the redirect read the link from
Redis or Postgres. k6 reported end-of-run summaries; there was no per-second
sampling and no repeat run.

## Results

### Baseline (no Redis)

| Metric | Result |
|---|---:|
| Total requests | 3,396 |
| Throughput | 112.88 req/s |
| Average latency | 88.22 ms |
| Median latency | 66.9 ms |
| p90 latency | 182.62 ms |
| p95 latency | 229.08 ms |
| Max latency | 514.6 ms |
| Failed requests | 0% |
| Successful checks | 100% |

### With Redis read cache

| Metric | Baseline | With Redis | Change |
|---|---:|---:|---:|
| Total requests | 3,396 | 4,260 | +25.5% |
| Throughput | 112.88 req/s | 141.66 req/s | +25.5% |
| Average latency | 88.22 ms | 70.28 ms | -20.3% |
| Median latency | 66.9 ms | 52.06 ms | -22.2% |
| p90 latency | 182.62 ms | 143.45 ms | -21.4% |
| p95 latency | 229.08 ms | 188.08 ms | -17.9% |
| Max latency | 514.6 ms | 465.97 ms | -9.5% |
| Failed requests | 0% | 0% | — |
| Successful checks | 100% | 100% | — |

## Gain vs previous

This is the first measurement in the series, so there is nothing to compare
against.

## What it means

- The cache removes a Postgres `SELECT` from the redirect, so the same 10 VUs
  complete more requests in 30 seconds.
- The click write (`INSERT INTO clicks` + `UPDATE links.click_count`) still runs
  on every redirect, so the redirect is still tied to a database write. The note
  at the end of the original report was right: the next lever is getting that
  write off the request path.
- This is a low-concurrency result. Report 02 shows the benefit disappears at
  50 VUs, where the write dominates.

## Limitations

- **The two runs used different short codes** (`/TqHYCcr` vs `/Krbv08C`), so
  this is a comparison of two equivalent links, not the same row.
- Only 10 VUs and one endpoint: this measures a quiet system, not a ceiling.
- One run per configuration. No p99, and no measure of run-to-run variance.
- Single machine: app, Postgres and Redis share CPU.
- The original one-off k6 script was not kept, so these exact numbers cannot be
  regenerated. The closest current equivalent is `redirect.js` with a fixed 10
  VUs.

## Reproduce

There is no preserved command for this exact run. The modern equivalent:

```bash
docker compose up -d postgres redis
./load-test/run.sh redirect
```

`redirect.js` ramps 20 → 100 VUs, so expect different numbers.

## What came next

[02 — mixed workload, cache on vs off](./02-mixed-workload-cache-on-vs-off.md):
at 50 VUs with writes, the cache showed no benefit. That result is what led to
moving click writes onto a queue.
