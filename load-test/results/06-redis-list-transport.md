# Step 3: Redis list transport

Purpose: test the hypothesis from `load-test5.md` — that BullMQ's per-job work,
not Postgres, was the ceiling above ~3.7k clicks/s. Replace the queue with a
plain Redis list (`RPUSH` / `BLMPOP ... COUNT`) and measure again on the same rig.

- **Date:** 9 December 2026
- **Tool:** k6 v2.4.0 (profiles), `tsx` (`load-test/drain-probe.ts`)
- **Commands:** `./load-test/run.sh redirect` (×3), `./load-test/run.sh`,
  `NO_REDIS=1 ./load-test/run.sh redirect`,
  `npx tsx load-test/drain-probe.ts 200000`,
  `npx tsx load-test/drain-probe.ts --sql 50000`
- **Environment:** Postgres 16 + Redis 7 in Docker, DB `url_shortener_loadtest`,
  Redis `/2`, server on `:3100`, `EMAIL_PROVIDER=console`
- **Transport:** `RPUSH clicks:queue <json>` producer,
  `BLMPOP 0.1 1 clicks:queue LEFT COUNT 500` consumer, one worker process,
  `CLICK_QUEUE_BATCH_SIZE=500`, `CLICK_QUEUE_BLOCK_MS=100`
- **Semantics:** at-most-once. A failed batch is re-pushed once, then the worker
  backs off 1 s.

> **Note on the mixed profile.** Same as previous reports: it is a
> realism/regression probe, generator-bound at ~42 req/s, not a throughput
> target. `redirect.js` and the isolated drain measure capacity.

## Results

### Redirect (worker on, everything on one box)

| Run | Throughput | avg | p95 | p99 | Clicks written | clicks / `click_count` | Failed |
|---|---:|---:|---:|---:|---:|---|---:|
| BullMQ baseline (`load-test5.md`) | 2,860 req/s | — | 32.2 ms | — | 228,965 | exact | 0% |
| 1 | **9,286 req/s** | 5.08 ms | 8.58 ms | 10.44 ms | 743,090 | exact | 0% |
| 2 | **10,009 req/s** | 4.70 ms | 7.97 ms | 9.61 ms | 800,986 | exact | 0% |
| 3 | **11,124 req/s** | 4.23 ms | 7.54 ms | 9.42 ms | 890,259 | exact | 0% |

- Median of the three runs: **10,009 req/s**, i.e. **3.5×** the BullMQ baseline
  (range 3.2×–3.9×).
- p95 fell from 32.2 ms to **7.5–8.6 ms** (~4× lower).
- The queue was empty after every run and every run drained in 0–1 s.
- Clicks were ingested **in real time at the same rate** as the redirects
  (743k / 801k / 890k clicks over the 80 s profile ≈ 9.3k–11.1k clicks/s),
  which is ~3× the old worker's best and ~50–58% of the direct-SQL ceiling.

The three runs drifted upward (9.3k → 10.0k → 11.1k). Quote the range and the
median, not the best run.

### Mixed (worker on)

| Metric | Step 2 (`load-test5.md`) | Step 3 |
|---|---:|---:|
| Throughput | ~42 req/s | 42.29 req/s |
| p95 | — (29.4 ms in `load-test2`) | 15.32 ms |
| checks succeeded | 100% | 100% (3,802 / 3,802) |
| Failed requests | 0% | 0% |
| clicks / `click_count` | 2,747 / 2,747 | 2,681 / 2,681 |
| Queue after k6 | 0 | 0 |

No regression. Latency is better than the Redis-on mixed run in `load-test2`
(29.4 ms → 15.3 ms p95), though that comparison spans several code changes and
should be treated as directional.

### Redis down (`NO_REDIS=1 redirect`)

| Metric | Step 2 baseline | Step 3 |
|---|---:|---:|
| Throughput | 114.8 req/s | 111.1 req/s |
| p95 | 925 ms | 974.9 ms |
| Failed requests | 0% | 0% (0 of 8,890) |

Unchanged within noise: the synchronous `recordClick` fallback still works, and
the redirect still never hangs when the queue's Redis is unreachable.

### Isolated drain (worker only, no API, no k6)

`load-test/drain-probe.ts` seeds 200,000 clicks into Redis `/2`, starts only the
built worker, and samples `LLEN` + row count once per second.

| Metric | BullMQ (`load-test5.md`) | Redis list |
|---|---:|---:|
| Drain time | 55.7 s | **11.3 s** |
| Median steady-state rate | ~3,792 clicks/s | **~18,250 clicks/s** |
| Peak 1 s rate | — | 19,500 clicks/s |
| clicks / `click_count` | 200,000 / 200,000 | 200,000 / 200,000 |

**~4.8× the BullMQ worker.** Sample trace:
`0s 191,500/8,000 → 5s 109,000/91,000 → 11s 0/200,000`. The 8,000 rows at the
first sample are clicks drained during the probe's 500 ms settle before the
clock starts, which makes the 17,646/s overall figure slightly conservative.

### Direct batch writes (no queue)

`npx tsx load-test/drain-probe.ts --sql 50000`:

| Metric | `load-test5.md` | Now |
|---|---:|---:|
| Rate | ~19,300 rows/s | **26,511 rows/s** |
| clicks / `click_count` | 50,000 / 50,000 | 50,000 / 50,000 |

Same statement (`INSERT ... UNNEST` + grouped `UPDATE`). The difference is the
machine's state on the day (page cache, Docker VM, no competing load), not a
code change. It means today's realistic database ceiling is ~26.5k rows/s.

## Interpretation

- **The hypothesis held.** BullMQ's per-job lifecycle was the limiter. Removing
  it moved end-to-end redirect throughput from ~2.9k to ~10k req/s and the
  worker from ~3.8k to ~18.3k clicks/s.
- **The bottleneck has moved to Postgres writes.** The worker reaches ~69% of
  the direct-SQL ceiling (18.3k vs 26.5k). Batching is still doing its job; the
  remaining gap is write throughput, not transport.
- **The redirect path is not the limit either.** k6 used ~2.3 of 14 cores, the
  node server ~0.8 core, and the Docker VM ~0.5 core during the redirect runs.
  These numbers are not generator-bound.
- **The list was the right trade.** BullMQ's retries, job history and stalled-job
  recovery were unused (`attempts: 1`), so the swap removed cost without losing a
  guarantee that was relied on. What remains is at-most-once, unchanged.

## Tradeoffs kept

- **At-most-once:** a crash can lose the popped batch (≤ 500 clicks). Same class
  of risk as before.
- **Eventual consistency:** stats lag by one pop (~100 ms at most).
- **Manual recovery:** there is no stalled-job detection; the 1 s backoff on a
  failed write is the whole failure policy.
- **Unbounded backlog:** `LLEN` is the only backpressure signal. Nothing trims
  the list, so a dead worker grows Redis memory until someone notices.

## Harness notes

- `run.sh` now reports `LLEN clicks:queue` and sleeps 2 s after the list drains,
  so an in-flight batch cannot show up as a false clicks/`click_count` mismatch.
- `drain-probe.ts` is **kept** this time (the `load-test5` probe was deleted). It
  refuses to run unless `DB_NAME=url_shortener_loadtest` and `REDIS_URL` ends in
  `/2`, so it cannot touch the dev DB or Redis `/0`. It needs a build first.
- The old "first redirect falls back because the queue Redis is not ready" log
  line is gone: `server.ts` warms the producer connection at startup. Server logs
  had zero fallback/error lines across all runs, and the worker logged only its
  start line and `SIGTERM`.
- `npm run build` now removes `dist/` first, so a stale build cannot be measured
  by accident.

## Caveats

- Single machine: k6, server, worker, Postgres and Redis share one box. These are
  ceilings for this box, not production forecasts.
- One hot link, no think time. The redirect profile is deliberately the worst
  case for row contention.
- CPU figures come from coarse `ps` sampling every 3 s, not a profiler.
- The seeded drain uses a pipelined producer to fill the list; that seed rate
  (~87k/s) is a setup detail, not application capacity.
