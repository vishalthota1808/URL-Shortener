# 04. Queue + worker, no batching (9 December 2026)

**Question:** Is the awaited click write the thing capping the redirect? If it
moves to a background worker, how fast can the redirect go — and can the worker
keep up?

**Answer:** Yes, the write was the cap: **118 → 8,674 req/s** and p95 919 ms →
9.6 ms. But the worker wrote only **~141 clicks/s**, so a **684,446-job backlog**
formed. Queueing alone moved the problem; it did not solve the write capacity.

- **Status:** historical. Superseded by batching ([05](./05-batched-writes-bullmq.md))
  and the Redis list transport ([06](./06-redis-list-transport.md)).
- **Report:** 4 of 6.

## Setup

| Item | Value |
|---|---|
| Date | 9 Dec 2026 |
| Tool | k6 v2.4.0 |
| Scripts | `load-test/redirect.js`, `load-test/mixed.js` |
| Transport | BullMQ queue `clicks`, one job per redirect |
| Worker | separate process, concurrency 10 (= `pg` pool size) |
| Batching | **none** — one job = one `INSERT` + one `UPDATE` |
| Semantics | `attempts: 1` (at-most-once) |
| Environment | Postgres 16 + Redis 7 in Docker, DB `url_shortener_loadtest`, Redis `/2`, server on `:3100`, `EMAIL_PROVIDER=console` |

The redirect now calls `enqueueClick` (awaited) and returns 302 without waiting
for Postgres. A separate `node dist/workers/clickWorker.js` process consumes the
queue. If Redis is unavailable, the route writes the click synchronously as a
fallback.

## Prerequisites

- Docker Postgres + Redis: `docker compose up -d postgres redis`
- `k6` installed
- `npm run build` (the harness runs `dist/server.js` and `dist/workers/clickWorker.js`)
- For the `NO_REDIS=1` run, port 6399 must be unused — the harness points Redis
  there so every command fails fast

## Method

```bash
./load-test/run.sh              # mixed + worker
./load-test/run.sh redirect     # hot redirect + worker
NO_REDIS=1 ./load-test/run.sh redirect   # fallback path, no worker
```

The harness starts the server and the worker, runs k6, then reports queue depth
and whether `COUNT(clicks)` equals `SUM(links.click_count)`.

## Results

| Run | Throughput | Avg | p95 | p99 | Failed | Queue after k6 |
|---|---:|---:|---:|---:|---:|---|
| Baseline ([03](./03-pre-queue-redirect-ceiling.md)) | 118.4 req/s | 411 ms | 919 ms | 1.07 s | 0% | — |
| **Redirect, worker on** | **8,674 req/s** | 5.5 ms | 9.6 ms | 13.1 ms | 0% | 684,446 waiting, 10 active |
| **Mixed, worker on** | 43.0 req/s | 5.9 ms | 12.3 ms | — | 0% | 0 waiting, 0 active |
| **NO_REDIS redirect** | 114.8 req/s | 424 ms | 925 ms | 1.04 s | 0% | skipped |

Click totals (`rows in clicks` / `SUM(links.click_count)`):

| Run | clicks rows | SUM(click_count) |
|---|---:|---:|
| Redirect, worker on | 15,125 | 15,125 |
| Mixed, worker on | 2,604 | 2,604 |

## Gain vs previous

| Metric | 03 (pre-queue) | 04 (queue) | Change |
|---|---:|---:|---:|
| Redirect throughput | 118.4 req/s | 8,674 req/s | **~73×** |
| Redirect p95 | 919 ms | 9.6 ms | **~96× lower** |
| Worker write rate | ~118 clicks/s (inline) | ~141 clicks/s | ~1.2× |
| Queue after k6 | — | 684,446 jobs | unbounded |

## What it means

- **The awaited Postgres write was the cap.** Removing it from the request path
  took redirects from ~118 to ~8,674 req/s and cut p95 from 919 ms to 9.6 ms.
- **Write capacity did not improve.** In 30 s the worker drained ~4,245 jobs
  (~**141 clicks/s**) — the same order as the 118/s synchronous baseline. One
  job is still one `INSERT` + one `UPDATE`, and every job locks the same hot
  `links` row. This is the justification for batching.
- **At realistic load the worker keeps up.** The mixed run left the queue empty,
  and `clicks` matched `SUM(click_count)` exactly — no lost or double-counted
  clicks.
- **Redis-down fallback works.** With `NO_REDIS=1`, every request still got its
  302 (0% failures) at the old ~115 req/s. Analytics never blocks the redirect.
- **The 8,674 number is "enqueue-only".** The backlog is the work that wasn't
  done. Report 05 measures the full pipeline.

## Incident: Redis-down run hung

The first `NO_REDIS=1 redirect` attempt hung: every redirect waited 60 s (k6's
timeout) and failed. `queue.add()` never rejected, so the Postgres fallback never
ran.

Cause: BullMQ's `RedisConnection.waitUntilReady()` waits for a `ready` event.
With Redis unreachable, ioredis retries forever by default, so neither `ready`
nor `end` fires and the promise never settles. `maxRetriesPerRequest` and
`enableOfflineQueue` do not help because the command is never sent.

Fix: `enqueueClickJob` checks `connection.status === "ready"` before calling
`add()` and throws otherwise; the existing catch in `enqueueClick` then writes
the click synchronously. ioredis's normal reconnect was untouched, so the queue
recovers when Redis returns.

## Limitations

- **The backlog is an estimate, not a peak.** The harness samples queue depth
  after k6 stops, and the worker keeps draining during ramp-down, so the true
  backlog was higher than 684k.
- The ~141 clicks/s figure comes from one 30 s window, not a steady-state
  measurement.
- Single machine: k6, server, worker, Postgres and Redis share CPU.
- One run per configuration; no repeat to estimate variance.
- At-most-once: a crash can lose a job (this design had no retries by choice).

## Reproduce

```bash
docker compose up -d postgres redis
./load-test/run.sh redirect
NO_REDIS=1 ./load-test/run.sh redirect
```

The harness now also waits for the Redis list to drain and prints the
`clicks` / `click_count` totals.

## What came next

[05 — batched writes](./05-batched-writes-bullmq.md): one multi-row `INSERT` and
one grouped `UPDATE` per batch, raising the worker from ~141 to ~3,792 clicks/s.
