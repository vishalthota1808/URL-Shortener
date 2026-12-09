# 06. Redis list transport (9 December 2026) — current design

**Question:** Report 05 blamed BullMQ's per-job Redis work for the ~3.7k clicks/s
ceiling. If the queue is replaced by a plain Redis list with an atomic multi-pop,
does throughput rise?

**Answer:** Yes, decisively. Redirect throughput went **2,860 → ~10,000 req/s**
(median of three runs) and isolated ingestion went **3,792 → ~18,250 clicks/s**.
The limit moved to Postgres writes, not the transport.

- **Status:** **current** as of 9 Dec 2026.
- **Report:** 6 of 6.

## Setup

| Item | Value |
|---|---|
| Date | 9 Dec 2026 |
| Tool | k6 v2.4.0; `load-test/drain-probe.ts` |
| Scripts | `load-test/redirect.js` (×3), `load-test/mixed.js` |
| Transport | Redis list: producer `RPUSH clicks:queue <json>`, consumer `BLMPOP <blockMs> 1 clicks:queue LEFT COUNT <batchSize>` |
| Batch size | `CLICK_QUEUE_BATCH_SIZE=500` |
| Block | `CLICK_QUEUE_BLOCK_MS=100` (idle block, not an accumulation window) |
| Worker | one process |
| Semantics | at-most-once; a failed batch is re-pushed once, then the worker backs off 1 s |
| Environment | Postgres 16 + Redis 7 in Docker, DB `url_shortener_loadtest`, Redis `/2`, server on `:3100`, `EMAIL_PROVIDER=console` |

`BLMPOP` returns immediately when the list has clicks (up to 500) and waits 100 ms
only when it is empty. Under load batches are full; under light load partial
batches are written immediately. There is no `BRPOPLPUSH`-style ack: a popped
batch is gone from Redis.

## Prerequisites

- Docker Postgres + Redis: `docker compose up -d postgres redis`
- `k6` installed
- `npm run build` (the harness and the probe run `dist/`)
- The drain probe requires `DB_NAME=url_shortener_loadtest` and a `REDIS_URL`
  ending in `/2`; it refuses anything else

## Method

```bash
./load-test/run.sh redirect              # ×3 for the median
./load-test/run.sh                       # mixed
NO_REDIS=1 ./load-test/run.sh redirect   # synchronous fallback
npx tsx load-test/drain-probe.ts 200000  # isolated worker
npx tsx load-test/drain-probe.ts --sql 50000  # SQL only
```

`run.sh` reports `LLEN clicks:queue`, waits for it to empty (default 120 s),
sleeps 2 s so an in-flight batch can commit, then prints `COUNT(clicks)` and
`SUM(links.click_count)`.

## Results

### Redirect (worker on, everything on one box)

| Run | Throughput | avg | p95 | p99 | Clicks written | clicks / `click_count` | Failed |
|---|---:|---:|---:|---:|---:|---|---:|
| BullMQ baseline ([05](./05-batched-writes-bullmq.md)) | 2,860 req/s | — | 32.2 ms | — | 228,965 | exact | 0% |
| 1 | **9,286 req/s** | 5.08 ms | 8.58 ms | 10.44 ms | 743,090 | exact | 0% |
| 2 | **10,009 req/s** | 4.70 ms | 7.97 ms | 9.61 ms | 800,986 | exact | 0% |
| 3 | **11,124 req/s** | 4.23 ms | 7.54 ms | 9.42 ms | 890,259 | exact | 0% |

- Median: **10,009 req/s**, about **3.5×** the BullMQ number (range 3.2–3.9×).
- p95 fell from 32.2 ms to **7.5–8.6 ms** (~4× lower).
- The queue was empty after every run and drained in 0–1 s.
- Clicks were ingested in real time at the redirect rate (743k / 801k / 890k over
  the 80 s profile ≈ 9.3k–11.1k clicks/s).
- The three runs drifted upward (9.3k → 10.0k → 11.1k). Quote the range and the
  median, not the best run.

### Mixed (worker on)

| Metric | 05 (`load-test5`) | 06 |
|---|---:|---:|
| Throughput | ~42 req/s | 42.29 req/s |
| p95 | — (29.4 ms in report 02) | 15.32 ms |
| Checks succeeded | 100% | 100% (3,802 / 3,802) |
| Failed requests | 0% | 0% |
| clicks / `click_count` | 2,747 / 2,747 | 2,681 / 2,681 |
| Queue after k6 | 0 | 0 |

No regression. Latency is better than the Redis-on mixed run in
[02](./02-mixed-workload-cache-on-vs-off.md) (29.4 → 15.3 ms p95), but that
comparison spans several code changes and is directional only.

### Redis down (`NO_REDIS=1 redirect`)

| Metric | 05 baseline | 06 |
|---|---:|---:|
| Throughput | 114.8 req/s | 111.1 req/s |
| p95 | 925 ms | 974.9 ms |
| Failed requests | 0% | 0% (0 of 8,890) |

Within noise: the synchronous `recordClick` fallback still works, and the
redirect never hangs when the queue's Redis is unreachable.

### Isolated drain (worker only, no API, no k6)

| Metric | 05 (BullMQ) | 06 (Redis list) |
|---|---:|---:|
| Drain time | 55.7 s | **11.3 s** |
| Median steady-state rate | ~3,792 clicks/s | **~18,250 clicks/s** |
| Peak 1 s rate | — | 19,500 clicks/s |
| clicks / `click_count` | 200,000 / 200,000 | 200,000 / 200,000 |

**~4.8× the BullMQ worker.** Sample trace:
`0s 191,500/8,000 → 5s 109,000/91,000 → 11s 0/200,000`. The 8,000 rows at the
first sample are clicks drained during the probe's 500 ms settle before the clock
starts, which makes the 17,646/s overall figure slightly conservative.

### Direct batch writes (no queue)

| Metric | 05 | 06 |
|---|---:|---:|
| Rate | ~19,300 rows/s | **26,511 rows/s** |
| clicks / `click_count` | 50,000 / 50,000 | 50,000 / 50,000 |

Same statement (`INSERT ... UNNEST` + grouped `UPDATE`). The difference is the
machine's state on the day (page cache, Docker VM, no competing load), not a code
change. Today's realistic database ceiling is ~26.5k rows/s.

## Gain vs previous

| Metric | 05 (BullMQ) | 06 (Redis list) | Change |
|---|---:|---:|---:|
| Redirect, end-to-end | 2,860 req/s | ~10,009 req/s | **3.5×** |
| Redirect p95 | 32.2 ms | 7.5–8.6 ms | **~4× lower** |
| Isolated ingestion | 3,792 clicks/s | ~18,250 clicks/s | **4.8×** |
| Batch SQL alone | 19,300 rows/s | 26,511 rows/s | machine variance |
| Queue after k6 | 0 | 0 | unchanged |

## What it means

- **The hypothesis held.** BullMQ's per-job lifecycle was the limiter. Removing
  it moved end-to-end redirects from ~2.9k to ~10k req/s and the worker from
  ~3.8k to ~18.3k clicks/s.
- **The bottleneck has moved to Postgres writes.** The worker reaches ~69% of
  the direct-SQL ceiling (18.3k vs 26.5k). Batching still does its job; the
  remaining gap is write throughput, not transport.
- **The redirect path is not the limit either.** k6 used ~2.3 of 14 cores, the
  Node server ~0.8 core, and the Docker VM ~0.5 core during the redirect runs.
  These numbers are not generator-bound.
- **The list was the right trade.** BullMQ's retries, job history and
  stalled-job recovery were unused (`attempts: 1`), so the swap removed cost
  without losing a guarantee that was relied on.

## Tradeoffs kept

- **At-most-once:** a crash can lose the popped batch (≤ 500 clicks). Same class
  of risk as before.
- **Eventual consistency:** stats lag by one pop (~100 ms at most).
- **Manual recovery:** no stalled-job detection; the 1 s backoff on a failed
  write is the whole failure policy.
- **Unbounded backlog:** `LLEN` is the only backpressure signal. Nothing trims
  the list, so a dead worker grows Redis memory until someone notices.

## Harness notes

- `run.sh` reports `LLEN clicks:queue` and sleeps 2 s after the list drains, so
  an in-flight batch cannot show up as a false counts mismatch.
- `drain-probe.ts` is **kept** (the report 05 probe was deleted). It refuses to
  run unless `DB_NAME=url_shortener_loadtest` and `REDIS_URL` ends in `/2`, so it
  cannot touch the dev DB or Redis `/0`. It needs a build first.
- The old "first redirect falls back because queue Redis is not ready" log line
  is gone: `server.ts` warms the producer connection at startup.
- `npm run build` removes `dist/` first, so a stale build cannot be measured.

## Caveats

- Single machine: k6, server, worker, Postgres and Redis share one box. These are
  ceilings for this box, not production forecasts.
- One hot link, no think time. The redirect profile is deliberately the worst
  case for row contention.
- CPU figures come from coarse `ps` sampling every 3 s, not a profiler.
- The seeded drain uses a pipelined producer to fill the list; that seed rate
  (~87k/s) is a setup detail, not application capacity.
- The mixed profile is a realism/regression probe (~42 req/s), not a throughput
  target.

## Reproduce

```bash
npm run build
docker compose up -d postgres redis

./load-test/run.sh redirect
./load-test/run.sh
NO_REDIS=1 ./load-test/run.sh redirect

DB_NAME=url_shortener_loadtest REDIS_URL=redis://localhost:6379/2 \
  npx tsx load-test/drain-probe.ts 200000
DB_NAME=url_shortener_loadtest REDIS_URL=redis://localhost:6379/2 \
  npx tsx load-test/drain-probe.ts --sql 50000
```

## What came next

Nothing is planned. At the project's realistic traffic (~42 req/s), the worker
has large headroom. If ingestion ever needs more than ~18k clicks/s, the lever is
**Postgres writes** (larger batches, `COPY`, index cost, partitioning), not the
transport.
