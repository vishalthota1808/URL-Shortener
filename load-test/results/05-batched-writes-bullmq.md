# Step 2: batched click writes

Purpose: move click writes into batches so the worker stops doing one write per
click, and find out what limits the pipeline once the database is no longer the
hot spot. Compare against `load-test4.md` (queue only, no batching).

- **Date:** 9 December 2026
- **Tool:** k6 v2.4.0 (load profiles), `tsx` (isolated drain probe)
- **Commands:** `./load-test/run.sh`, `./load-test/run.sh redirect`, plus a
  temporary `tsx` probe (deleted afterwards — see "Isolated drain").
- **Environment:** Postgres 16 + Redis 7 in Docker, DB `url_shortener_loadtest`,
  Redis `/2`, server on `:3100`, `EMAIL_PROVIDER=console`
- **Batching:** `CLICK_QUEUE_BATCH_SIZE=500`, `CLICK_QUEUE_FLUSH_MS=100`,
  worker concurrency = batch size.

> **Note on the mixed profile.** Mixed is a *realism/regression* test we added
> while building this project — not a product requirement, not an acceptance
> test, and not the throughput target. Nothing in the app is designed around it.
> It is generator-bound at ~43 req/s (50 VUs with think time) and mostly answers
> "does the system behave correctly under a realistic mix?". The redirect profile
> and the isolated drain are what measure capacity.

## Results

### Mixed (worker on)

| Metric | Step 1 (`load-test4.md`) | Step 2 |
|---|---:|---:|
| Throughput | 43.0 req/s | ~42 req/s |
| Queue after k6 | 0 waiting | 0 waiting |
| Drain | 0 s | 1 s |
| clicks / click_count | 2,604 / 2,604 | **2,747 / 2,747** |

No regression. Realistic traffic is far below every limit measured below.

### Redirect (worker on, everything on one box)

| Metric | Step 1 (queue only) | Step 2 (batching) |
|---|---:|---:|
| Throughput | 8,674 req/s | **2,860 req/s** |
| Iteration p95 | 9.6 ms | **32.2 ms** |
| Queue after k6 | 684,446 waiting | **0** |
| Drain time | did not drain (680k left after 30 s) | **0 s** |
| Clicks written | 15,125 | **228,965** |
| clicks / click_count | 15,125 / 15,125 | **228,965 / 228,965** |
| Failed jobs | — | **0** |

The redirect number is **lower than Step 1 on purpose**. Step 1 enqueued at
8.7k/s while writing only 141 clicks/s — the 684k backlog was the difference.
Step 2's 2.86k/s is doing the real work, with the queue empty.

### Isolated drain (worker only, no API, no k6)

A temporary `tsx` probe seeded clicks directly into Redis `/2`, started only the
worker, and sampled `clicks` once per second until the queue was empty. The
script was deleted after use; it hardcoded the load-test DB and Redis `/2` and
refused to run otherwise.

**200,000 clicks (authoritative run):**

| Metric | Value |
|---|---:|
| Enqueue time (setup, not measured as capacity) | 17.3 s |
| Drain time | 55.7 s |
| Median rate (after 5 s warm-up) | **~3,792 clicks/s** |
| First half → second half | 3,748 → 3,623 /s |
| clicks / click_count | 200,000 / 200,000 |

The first 50k run reported ~3,306/s; the 200k run shows that was start-up
skew — steady state is ~3.6–3.8k/s. The ~3% drift between halves is treated as
noise/table growth, not a trend.

### Direct batch writes (no BullMQ)

Same temporary probe, second phase: loop `writeClickBatch` with arrays of 500
synthetic clicks, no queue at all.

| Metric | Value |
|---|---:|
| Clicks | 50,000 |
| Time | 2.6 s |
| Rate | **~19,300 rows/s** |
| clicks / click_count | 50,000 / 50,000 |

## Interpretation

- **The database is no longer the bottleneck.** Batched SQL does ~19.3k rows/s;
  the worker pipeline tops out near 3.7k clicks/s. The gap is the queue
  transport, not Postgres.
- **BullMQ's per-job work is the limiter above ~3.7k/s.** Each job is moved
  wait → active → completed with its own Lua scripts and lock handling. Batching
  removed the per-click *SQL* cost, but not the per-click *queue* cost.
- **End-to-end 2.86k/s is pessimistic.** API, k6, Redis, Postgres and the worker
  all shared one machine. In a real deployment the worker has its own process
  (or host), so its writes would not drag the redirect rate down.
- **Batching is what made the queue a win.** Without it, the worker was slower
  than the old synchronous path (141 vs 118 clicks/s) and the backlog exploded.

## Was BullMQ the right call?

Yes, at this scale. It provides durability across restarts, failure records,
retries, a separate worker, and backpressure — the reasons to use a queue at
all. A plain Redis list would move jobs faster (multi-pop per round trip) but
would require rebuilding job lifecycle and acks by hand for no benefit at
realistic traffic. BullMQ should only be replaced if click ingestion genuinely
needs to exceed ~3.7k/s, and that should be measured, not guessed.

Honest tradeoffs kept from Step 1:

- **At-most-once:** a crash can lose the in-flight batch (≤ 500 clicks).
  Acceptable for analytics, not for billing.
- **Eventual consistency:** stats lag by up to `flushMs` (~100 ms).
- **Operational weight:** a second process and a queue backlog to watch.

Also honest: at the project's realistic load (~43 req/s) the original
synchronous design was already sufficient. The queue is headroom and a learning
exercise, not a response to current demand.

## Harness notes

- `run.sh` now waits up to `DRAIN_TIMEOUT_SECONDS` (default 120) for the queue to
  empty and prints the drained count and rate.
- One harmless startup log per run:
  `Failed to enqueue click; falling back to Postgres: ... Click queue Redis is
  not ready` — the first redirect after boot can arrive before the producer's
  lazy Redis connection is ready. One click is written synchronously.
- Zero failed jobs in Redis; zero worker errors in every Step 2 run.

## Caveats

- Single machine (Docker), one hot link, synthetic no-think-time traffic. These
  are capacity ceilings for this box, not production forecasts.
- 200k queued jobs are tens of MB in Redis; memory was never the constraint.
- The isolated drain and direct-write phases used a throwaway script that is no
  longer in the repo; the method is described above.
