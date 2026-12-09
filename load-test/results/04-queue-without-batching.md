# Step 1: click queue + worker (Step 1 results)

Purpose: measure what moving the click write off the redirect path does.
Compare against the pre-queue ceiling in `load-test3.md` (**~118 req/s**).

- **Date:** 9 December 2026
- **Tool:** k6 v2.4.0
- **Commands:** `./load-test/run.sh` (mixed), `./load-test/run.sh redirect`,
  `NO_REDIS=1 ./load-test/run.sh redirect`
- **Environment:** Postgres 16 + Redis 7 in Docker, DB `url_shortener_loadtest`,
  Redis `/2`, server on `:3100`, `EMAIL_PROVIDER=console`
- **Queue:** BullMQ `clicks`, one job per redirect, worker concurrency 10
  (same as the `pg` pool size). No batching yet — that is Step 2.

## Results

| Run | Throughput | Avg | p95 | p99 | Failed | Queue after k6 |
|---|---:|---:|---:|---:|---:|---|
| Baseline (`load-test3.md`) | 118.4 req/s | 411 ms | 919 ms | 1.07 s | 0% | — |
| **Redirect, worker on** | **8,674 req/s** | 5.5 ms | 9.6 ms | 13.1 ms | 0% | 684,446 waiting, 10 active |
| **Mixed, worker on** | 43.0 req/s | 5.9 ms | 12.3 ms | — | 0% | 0 waiting, 0 active |
| **NO_REDIS redirect** | 114.8 req/s | 424 ms | 925 ms | 1.04 s | 0% | skipped |

Click totals (`rows in clicks` / `SUM(links.click_count)`):

| Run | clicks rows | SUM(click_count) |
|---|---:|---:|
| Redirect, worker on | 15,125 | 15,125 |
| Mixed, worker on | 2,604 | 2,604 |

## Interpretation

- **The awaited Postgres write was the cap.** Removing it from the request path
  took redirects from ~118 to ~8,674 req/s (about **73x**) and cut p95 from
  919 ms to 9.6 ms. The server no longer waits for the write before answering.
- **Write capacity did not improve.** After k6, 684,446 jobs were waiting and
  the worker drained only ~4,245 in 30 s (~**141 clicks/s**) — the same order as
  the 118/s synchronous baseline. One job is still one `INSERT` + one
  `UPDATE`, and every job locks the same hot `links` row. This is the
  justification for Step 2 (batching).
- **At realistic load the worker keeps up.** The mixed run left the queue empty
  and drained instantly. `clicks` rows matched `SUM(click_count)` exactly, so
  no clicks were lost or double-counted.
- **Redis-down fallback works.** With `NO_REDIS=1` every request still got its
  302 (0% failures) and throughput fell back to the old ~115 req/s. Analytics
  never blocks the redirect.
- **Drain time is an estimate, not the peak.** The harness samples queue depth
  after k6 stops, and the worker keeps draining during ramp-down, so the real
  backlog was higher than 684k.

## Bug found and fixed

The first `NO_REDIS=1 redirect` attempt hung: every redirect waited 60 s (k6's
timeout) and failed. `queue.add()` never rejected, so the Postgres fallback
never ran.

Cause: BullMQ's `RedisConnection.waitUntilReady()` waits for a `ready` event on
the Redis client. When Redis is unreachable, ioredis retries forever by default,
so neither `ready` nor `end` is emitted and the promise never settles.
`maxRetriesPerRequest` and `enableOfflineQueue` do not help because the command
is never sent.

Fix: in `src/lib/clickQueue.ts`, `enqueueClickJob` checks
`connection.status === "ready"` before calling `add()`, and throws otherwise.
The existing catch in `enqueueClick` then writes the click synchronously.
ioredis's normal reconnect is untouched, so the queue recovers when Redis
returns.
