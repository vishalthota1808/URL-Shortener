# URL Shortener — progress record (through 10 Dec 2026)

A chronological record of what was built, what was measured, and what each
step achieved. This is the "where we started, what we did, what we got" file.
It now covers the Redis-list transport swap (Step 3).

---

## 1. What the project is

A URL shortener API with:

- JWT access tokens (15 min) + opaque, rotating refresh tokens (stored as SHA-256)
- Email verification and password reset (single-use, hashed tokens)
- Anonymous and owned links, custom aliases, expiry
- Redis read cache (optional; Postgres fallback)
- Redis-list click queue + separate worker
- Batched click writes to Postgres
- k6 load tests in an isolated environment

Stack: Node 26, TypeScript (ESM), Express 5, raw SQL via `pg`, zod, argon2,
ioredis, vitest + supertest, k6.

Redirect flow today:

1. `GET /:code` → `resolveLink` checks Redis, falls back to Postgres, writes through.
2. `enqueueClick` pushes one JSON click onto a Redis list with `RPUSH` (or writes
   synchronously if the queue is disabled / Redis is not ready).
3. A separate worker pops up to 500 at a time with `BLMPOP ... COUNT 500` and
   calls `writeClickBatch` (one `INSERT ... UNNEST` + one grouped
   `UPDATE click_count`).
4. Response is `302` to the original URL.

---

## 2. Starting point

Before load testing, the redirect path did two things synchronously:
read the link, then `recordClick` (one atomic CTE: `INSERT INTO clicks` +
`UPDATE links SET click_count = click_count + 1`), then respond `302`.

The first benchmark measured the redirect with a click write still in the
request path, and then with a Redis read cache.

### results/01-read-cache-single-endpoint.md — baseline vs Redis read cache
Date: 7–8 Dec 2026. Tool: k6, 10 VUs, 30 s, one short code.

| Metric | No Redis | With Redis | Change |
|---|---:|---:|---:|
| Throughput | 112.88 req/s | 141.66 req/s | +25.5% |
| Avg latency | 88.22 ms | 70.28 ms | -20.3% |
| p95 latency | 229.08 ms | 188.08 ms | -17.9% |
| Failed requests | 0% | 0% | — |

**What it established:** the cache helps when reads matter, but the click
write was still in the request path and remained the long-term limiter.
Next step: buffer clicks.

### What was built for this
- `src/lib/cache.ts` — single Redis client with fail-fast options.
- `src/services/links.service.ts` — cache-aside `resolveLink`, TTL clamped to
  link expiry, negative caching with `SET ... NX`, write-through on create,
  `DEL` on delete.
- `tests/links/redirect.test.ts` — hit, create-overwrites-negative, delete invalidation.

Known accepted race: delete concurrent with an in-flight resolve can re-cache
the deleted link; bounded by TTL.

---

## 3. Mixed workload check

### results/02-mixed-workload-cache-on-vs-off.md — mixed profile, Redis vs no Redis
Date: 8 Dec 2026. k6 ramp 20→50 VUs over ~90 s, think time 0.2–1.2 s.

Workload: 45% hot redirect, 25% long-tail redirect, 5% 404, 10% anonymous
create, 5% alias create, 10% dashboard.

| Metric | With Redis | Without Redis |
|---|---:|---:|
| Throughput | 42.01 req/s | 42.30 req/s |
| p95 latency | 29.37 ms | 23.61 ms |
| Failed requests | 0% | 0% |

**What it established:** at 50 VUs the workload was **write-bound**. Every
redirect still did the click write, all hot clicks contended on the same
`links.click_count` row, and the cache saved less than the write cost. The
cache showed ~zero net benefit here, while it had shown +25.5% on a single
endpoint at 10 VUs.

Important framing (corrected later): this mixed profile is a
**realism/regression probe we wrote**, not a product requirement and not the
throughput target. It is generator-bound at ~42–43 req/s (50 VUs with think
time). It answers "does the system behave correctly under a mixed load?", not
"what is the capacity?".

---

## 4. Step 0 — find the pre-queue ceiling

### results/03-pre-queue-redirect-ceiling.md — hot-redirect ceiling (baseline)
Date: 9 Dec 2026. `load-test/redirect.js`: no think time, one hot code,
10 s→20 VUs, 30 s→50, 30 s→100, 10 s→0. Cache warm.

| Metric | Value |
|---|---:|
| Throughput | 118.38 req/s |
| Redirects served | 9,474 |
| Avg latency | 411.1 ms |
| p95 latency | 919.0 ms |
| p99 latency | 1.07 s |
| Failures | 0% |

**What it established:** throughput plateaued at ~118 req/s while VUs climbed
20→100 and latency rose with load. Requests were queueing behind the awaited
Postgres click write. This was the number the queue work had to beat.

### What was built for this
- `load-test/mixed.js`, `load-test/redirect.js`, `load-test/seed.ts`,
  `load-test/run.sh` — isolated DB (`url_shortener_loadtest`), Redis `/2`,
  server on `:3100`, console email, logs under `/tmp`.
- `load-test/README.md` — how to run and read the profiles.

---

## 5. Step 1 — move the click write off the request path (queue + worker)

### What changed
- `src/lib/clickQueue.ts` — BullMQ producer with its own Redis connection.
- `src/services/clickQueue.service.ts` — `enqueueClick`: queue when enabled,
  synchronous `recordClick` otherwise or on failure.
- `src/workers/clickWorker.ts` — separate process, concurrency 10 (same as the
  `pg` pool).
- `src/config.ts` — `CLICK_QUEUE_ENABLED`, `CLICK_QUEUE_BATCH_SIZE`,
  `CLICK_QUEUE_FLUSH_MS`.
- `src/routes/links.routes.ts` — redirect calls `enqueueClick` and awaits it.
- Tests: queue-off path keeps the suite synchronous.

### results/04-queue-without-batching.md — queue only (no batching)
Date: 9 Dec 2026.

| Run | Throughput | p95 | Failed | Queue after k6 |
|---|---:|---:|---:|---:|
| Baseline (pre-queue) | 118.4 req/s | 919 ms | 0% | — |
| Redirect, worker on | **8,674 req/s** | 9.6 ms | 0% | 684,446 waiting |
| Mixed, worker on | 43.0 req/s | 12.3 ms | 0% | 0 |
| NO_REDIS redirect | 114.8 req/s | 925 ms | 0% | skipped |

**What it achieved:** removing the awaited write took redirects from ~118 to
~8,674 req/s (~73×) and cut p95 from 919 ms to 9.6 ms.

**What it did not achieve:** write capacity. The worker drained only ~4,245
clicks in 30 s (~141 clicks/s) — the same order as the old synchronous path.
One job was still one `INSERT` + one `UPDATE`, all locking the same hot
`links` row. 684k jobs were left waiting, so 8,674 req/s was **enqueue rate,
not end-to-end throughput**.

### Bug found and fixed
The first `NO_REDIS=1` run hung: every redirect waited 60 s.

- Cause: BullMQ's `RedisConnection.waitUntilReady()` waits for a `ready` event;
  with Redis unreachable, ioredis retries forever, so the promise never settles.
  `maxRetriesPerRequest` / `enableOfflineQueue` do not help because the command
  is never sent.
- Fix: `enqueueClickJob` checks `connection.status === "ready"` before
  `queue.add()` and throws otherwise; the existing catch writes synchronously.
- Result: `NO_REDIS=1` redirect completed at 114.8 req/s with 0% failures.

---

## 6. Step 2 — batch the writes

### What changed
- `src/lib/clickBatcher.ts` — groups jobs, flushes on full batch or after
  `flushMs`; each `add()` resolves only after its click is written; a failed
  write re-buffers the clicks; writes are serialized so batches never fight
  over the same row.
- `src/services/stats.service.ts` — `writeClickBatch`: one statement,
  `INSERT INTO clicks ... SELECT FROM UNNEST(...)` plus one grouped
  `UPDATE links SET click_count = click_count + counts.n`.
- `src/workers/clickWorker.ts` — worker funnels `job.data` into the batcher;
  concurrency = batch size (500) so a full batch can assemble; shutdown flushes.
- `tests/clicks/batch.test.ts` — batch SQL correctness, empty batch, full-batch
  flush, timed partial flush, failure re-buffer/retry.
- `load-test/run.sh` — waits for the queue to drain and reports drain rate and
  click totals.

Defaults: `CLICK_QUEUE_BATCH_SIZE=500`, `CLICK_QUEUE_FLUSH_MS=100`.

### results/05-batched-writes-bullmq.md — batched click writes
Date: 9 Dec 2026.

**Mixed (worker on):**

| Metric | Step 1 | Step 2 |
|---|---:|---:|
| Throughput | 43.0 req/s | ~42 req/s |
| Queue after k6 | 0 | 0 |
| clicks / click_count | 2,604 / 2,604 | 2,747 / 2,747 |

No regression; realistic-mix traffic stays far below the measured ceilings.

**Redirect (worker on, everything on one box):**

| Metric | Step 1 (queue only) | Step 2 (batching) |
|---|---:|---:|
| Throughput | 8,674 req/s | **2,860 req/s** |
| p95 iteration | 9.6 ms | **32.2 ms** |
| Queue after k6 | 684,446 waiting | **0** |
| Drain time | did not drain | **0 s** |
| Clicks written | 15,125 | **228,965** |
| clicks / click_count | 15,125 / 15,125 | **228,965 / 228,965** |
| Failed jobs | — | **0** |

The redirect number is **lower than Step 1 on purpose**: Step 1 was enqueueing
at 8.7k/s while writing only 141/s. Step 2's 2.86k/s is doing the real work,
with the queue empty.

**Isolated drain (worker only, 200,000 clicks):**

| Metric | Value |
|---|---:|
| Drain time | 55.7 s |
| Median rate (after warm-up) | **~3,792 clicks/s** |
| First half → second half | 3,748 → 3,623 /s |
| clicks / click_count | 200,000 / 200,000 |

**Direct batch writes (no BullMQ), batches of 500:**

| Metric | Value |
|---|---:|
| Clicks | 50,000 |
| Time | 2.6 s |
| Rate | **~19,300 rows/s** |
| clicks / click_count | 50,000 / 50,000 |

**What it achieved:** batching raised write capacity ~26× over the unbatched
worker (141 → ~3.7k clicks/s) and made the queue a real win. The isolated
worker reached ~3.8k clicks/s; Postgres alone reached ~19.3k rows/s.

---

## 7. Where we were after Step 2 (BullMQ)

> Historical snapshot. The current numbers are in §10.

### Measured ceilings at that point (single box: Docker Postgres 16 + Redis 7,
server on `:3100`, worker alongside)

| Layer | Number | Notes |
|---|---:|---|
| Hot redirect, pre-queue, click write awaited | 118.4 req/s | report 03, 100 VUs, p95 919 ms |
| Hot redirect, queue + batching, queue empty | **2,860 req/s** | report 05, p95 32.2 ms, all on one box |
| Redirect enqueue rate (queue only) | 8,674 req/s | report 04; not end-to-end |
| Click ingestion, worker in isolation | **~3,792 clicks/s** | report 05 isolated drain |
| Direct batched SQL | **~19,300 rows/s** | report 05 |
| Redirect with Redis down / queue off | ~115 req/s | synchronous fallback, 0% failures |
| Mixed profile (regression probe) | ~42–43 req/s | generator-bound, not a target |

### The bottleneck moved each time

1. Awaited Postgres click write → ~118 req/s.
2. Queue removed it → 8.7k req/s enqueue, but writes fell to ~141/s.
3. Batching raised writes ~26× → ~3.8k clicks/s.
4. At that point the limit was **BullMQ's per-job transport cost** (~3 Lua round
   trips per click), not Postgres.
5. The database has ~5× headroom over the worker (~19.3k vs ~3.8k rows/s).
6. The HTTP/Redis/Express layers are nowhere near their own limits.

### Honest tradeoffs at that point
- **At-most-once:** `attempts: 1`; a worker crash could lose the in-flight batch
  (≤500 clicks). Fine for analytics, not for billing.
- **Eventual consistency:** stats lagged by the flush interval (~100 ms).
- **Operational weight:** a second process and a queue backlog to operate.
- **Unused BullMQ features:** retries, job history/UI, and stalled-job recovery
  were not actually used at `attempts: 1`, which is why replacing the transport
  was defensible.
- **Single-box measurements:** k6, server, Redis, Postgres, and worker shared
  one machine, so the redirect number is a floor, not a production forecast.
- **At realistic traffic (~42 req/s probe) the original synchronous design was
  already sufficient**; the queue is headroom and a learning exercise.

---

## 8. Step 3 — replace BullMQ with a Redis list (done)

Hypothesis from Step 2: above ~3.7k clicks/s the limiter was BullMQ's per-job
lifecycle (wait → active → completed, each a Lua call), not Postgres. Removing
the per-job state machine should let the worker approach the database ceiling.

### What changed

| File | Change |
|---|---|
| `src/lib/clickQueue.ts` | Producer only: `RPUSH clicks:queue <json>`, with a `status === "ready"` guard so a Redis outage falls back to `recordClick`. |
| `src/lib/clickConsumer.ts` (new) | Worker-side connection, `BLMPOP <blockMs> 1 clicks:queue LEFT COUNT 500`, payload validation (malformed entries logged and skipped), `requeueClicks`. |
| `src/services/clickDrain.service.ts` (new) | `drainOnce()`: pop → `writeClickBatch` → re-push once on failure → report `requeued` so the worker backs off 1 s. |
| `src/workers/clickWorker.ts` | Loop over `drainOnce`; graceful shutdown waits for the in-flight batch. |
| `src/lib/clickBatcher.ts` | **Deleted** — the worker loop is the batcher now. |
| `src/config.ts` | `CLICK_QUEUE_FLUSH_MS` → `CLICK_QUEUE_BLOCK_MS` (100). |
| `tests/clicks/queue.test.ts` (new) | Push/pop, drain + parity, partial batch, empty list, malformed payload, failure requeue → retry. |
| `tests/clicks/batch.test.ts` | Batcher tests removed; only `writeClickBatch` cases remain. |
| `package.json` | `bullmq` removed; `build` now runs `clean` (`rm -rf dist`) first. |

Two semantics decisions:

- **`BLMPOP`'s timeout is an idle block, not an accumulation window.** It returns
  immediately when clicks are queued and waits 100 ms only when the list is
  empty. Under load batches are full; under light load partial batches are
  written immediately.
- **At-most-once kept.** A failed write re-pushes the batch once (not a retry
  loop), which preserves click-count accuracy without buying a guarantee the app
  never used.

Two startup races were found and fixed: the worker's first `BLMPOP` and the
producer's first `RPUSH` both fired while the socket was still connecting.
`server.ts` now warms the producer without awaiting it, and the worker waits for
its consumer once before the loop.

### Results (`results/06-redis-list-transport.md`)

Redirect (one hot code, 100 VUs, three runs):

| | BullMQ | Redis list (median) | Change |
|---|---:|---:|---:|
| Throughput | 2,860 req/s | **10,009 req/s** | **3.5×** (range 3.2–3.9×) |
| p95 | 32.2 ms | **7.97 ms** | ~4× lower |
| Clicks written | 228,965 | 743k / 801k / 890k | exact parity every run |
| Queue after k6 | 0 | 0 | — |

Isolated drain (worker only, 200,000 clicks):

| | BullMQ | Redis list |
|---|---:|---:|
| Drain time | 55.7 s | **11.3 s** |
| Median steady rate | ~3,792/s | **~18,250/s** |
| Peak 1 s rate | — | 19,500/s |

Other checks: mixed 42.29 req/s (no regression, 2,681 clicks exact), Redis-down
fallback 111.1 req/s (0% failures), direct batch SQL 26,511 rows/s today.

### What it means

- The hypothesis held: **transport was the limiter**, and removing the per-job
  state machine gave 3.5× on the redirect path and 4.8× on the worker.
- **The bottleneck moved to Postgres writes.** The worker now reaches ~69% of the
  direct-SQL ceiling (18.3k vs 26.5k rows/s).
- The redirect number is not generator-bound: k6 used ~2.3 of 14 cores, node
  ~0.8 core, the Docker VM ~0.5 core.
- Cost of the swap: BullMQ's retries, job history and stalled-job recovery are
  gone — but they were unused at `attempts: 1`. At-most-once is unchanged.

---

## 9. What was built along the way (code inventory)

- Auth: register, login, refresh rotation, logout, email verification,
  forgot/reset password, `jwtMiddleware` + `optionalAuth`.
- Links: shorten (anonymous/owned), alias, list, delete, stats, overview,
  public redirect registered last as a catch-all.
- Cache: `src/lib/cache.ts`, cache-aside + negative caching + write-through +
  delete invalidation.
- Queue: `src/lib/clickQueue.ts` (producer), `src/lib/clickConsumer.ts`
  (consumer), `src/services/clickQueue.service.ts` (enqueue-or-fallback),
  `src/services/clickDrain.service.ts` (pop → batch write → requeue).
- Batching: `drainOnce()` plus `writeClickBatch` in `stats.service.ts` (the
  worker loop replaced `clickBatcher.ts`).
- Worker: `src/workers/clickWorker.ts` with graceful shutdown.
- Tests: auth, anonymous, ownership, shorten, redirect, cache, stats,
  verification, password reset, retry, route smoke tests, click batch, and the
  list transport.
- Load tests: `mixed.js`, `redirect.js`, `seed.ts`, `run.sh`, `drain-probe.ts`,
  `README.md`, reports `results/01-read-cache-single-endpoint.md` … `results/06-redis-list-transport.md`.
- Docs: `AGENTS.md` captures stack, conventions, cache/queue/load-test rules,
  gotchas, and the current measured ceilings.

---

## 10. Where we are now (after Step 3)

### Measured ceilings (same single box: Docker Postgres 16 + Redis 7,
server on `:3100`, worker alongside)

| Layer | Number | Notes |
|---|---:|---|
| Hot redirect, pre-queue, click write awaited | 118.4 req/s | report 03, p95 919 ms |
| Hot redirect, BullMQ + batching | 2,860 req/s | report 05, p95 32.2 ms |
| Hot redirect, Redis list (median of 3, 9 Dec) | 10,009 req/s | 9,286 / 10,009 / 11,124; p95 ~8 ms |
| Hot redirect, re-measured (median of 6, 10 Dec) | **~21,000 req/s** | 20,212–22,954; p95 ~4 ms; same code, faster box state |
| Click ingestion, worker in isolation | **~18,250 clicks/s** | report 06, peak 19,500/s |
| Direct batched SQL | **~26,500 rows/s** | 26,511 this run (19,300 earlier) |
| Redirect with Redis down / queue off | ~111 req/s | synchronous fallback, 0% failures |
| Mixed profile (regression probe) | 42.3 req/s | generator-bound, not a target |

### The bottleneck moved each time

1. Awaited Postgres click write → ~118 req/s.
2. Queue removed it → 8.7k req/s enqueue, but writes fell to ~141/s.
3. Batching raised writes ~26× → ~3.8k clicks/s.
4. BullMQ's per-job lifecycle capped end-to-end at 2.86k req/s.
5. Redis list → **~10k req/s end-to-end and ~18.3k clicks/s**.
6. Now **Postgres writes** are the limit (~26.5k rows/s; the worker is at ~69%).
7. Re-measured on 10 Dec with no code change: **~21k req/s**. The 10k → 21k jump is
   machine state (throughput doubled while latency halved at the same concurrency),
   not an optimization. Only same-session paired runs are comparable.

### Honest tradeoffs in the current design
- **At-most-once:** a crash can lose the popped batch (≤500 clicks). Fine for
  analytics, not for billing.
- **Eventual consistency:** stats lag by one pop (~100 ms).
- **No recovery machinery:** no retries, job history, or stalled-job detection.
  A failed write is re-pushed once and the worker backs off 1 s.
- **Unbounded backlog:** `LLEN` is the only backpressure signal, and nothing
  trims the list, so a dead worker grows Redis memory until someone notices.
- **Single-box measurements:** k6, server, Redis, Postgres and worker shared one
  machine, so redirect numbers are a floor, not a production forecast.
- **At realistic traffic (~42 req/s probe) the original synchronous design was
  already sufficient**; everything above is headroom and learning.

### If more throughput is ever needed

Measured order of levers, in cost order:

1. **Postgres writes** — larger batches, `COPY`, the `clicks (link_id,
   clicked_at)` index cost, partitioning.
2. **Redirect path** — combine the cache `GET` and the `RPUSH` in one Lua call,
   then run more app processes.

Do none of it without a measurement that demands it.
