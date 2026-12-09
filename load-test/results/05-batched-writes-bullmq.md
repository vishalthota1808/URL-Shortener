# 05. Batched writes with BullMQ (9 December 2026)

**Question:** Can batching the click writes make the worker fast enough to stop
the 684k backlog?

**Answer:** Yes. Grouping clicks into batches of 500 raised worker throughput
from **~141 to ~3,792 clicks/s (~26×)**, the queue emptied, and the redirect
pipeline became **~2,860 req/s end-to-end with zero backlog**. It also showed
that the next limit was BullMQ's per-job Redis work, not SQL.

- **Status:** historical. Superseded by the Redis list transport
  ([06](./06-redis-list-transport.md)).
- **Report:** 5 of 6.

## Setup

| Item | Value |
|---|---|
| Date | 9 Dec 2026 |
| Tool | k6 v2.4.0; a temporary `tsx` drain probe (deleted afterwards) |
| Scripts | `load-test/redirect.js`, `load-test/mixed.js` |
| Transport | BullMQ `clicks` |
| Batching | batch size **500**, flush interval **100 ms** |
| Worker | concurrency = batch size, so a full batch can assemble |
| Write | one `INSERT ... SELECT FROM UNNEST(...)` + one grouped `UPDATE` per link |
| Environment | Postgres 16 + Redis 7 in Docker, DB `url_shortener_loadtest`, Redis `/2`, server on `:3100`, `EMAIL_PROVIDER=console` |

The producer and the redirect route did not change. Only the worker changed: it
collects `job.data` into a buffer and writes when the buffer is full or after
`flushMs`.

## Prerequisites

- Docker Postgres + Redis: `docker compose up -d postgres redis`
- `k6` installed
- `npm run build` (the harness and the drain probe run `dist/`)
- For the drain probe: `DB_NAME=url_shortener_loadtest` and
  `REDIS_URL=redis://localhost:6379/2` (it refuses anything else)

## Method

```bash
./load-test/run.sh              # mixed
./load-test/run.sh redirect     # hot redirect
npx tsx load-test/drain-probe.ts 200000   # isolated worker drain
npx tsx load-test/drain-probe.ts --sql 50000  # SQL only, no queue
```

The isolated probe seeds clicks directly into Redis `/2`, starts **only** the
worker, and samples the row count once per second. The direct-SQL phase calls
`writeClickBatch` in a loop with no queue at all.

> The probe used for this report was a one-off script that was deleted
> afterwards. The same method now lives in
> [`../drain-probe.ts`](../drain-probe.ts); the numbers below are from the
> original run and were not re-measured.

## Results

### Mixed (worker on)

| Metric | 04 (queue only) | 05 (batching) |
|---|---:|---:|
| Throughput | 43.0 req/s | ~42 req/s |
| Queue after k6 | 0 | 0 |
| Drain | 0 s | 1 s |
| clicks / click_count | 2,604 / 2,604 | **2,747 / 2,747** |

No regression; realistic traffic is far below every limit in this report.

### Redirect (worker on, everything on one box)

| Metric | 04 (queue only) | 05 (batching) |
|---|---:|---:|
| Throughput | 8,674 req/s | **2,860 req/s** |
| Iteration p95 | 9.6 ms | **32.2 ms** |
| Queue after k6 | 684,446 waiting | **0** |
| Drain time | did not drain (680k left after 30 s) | **0 s** |
| Clicks written | 15,125 | **228,965** |
| clicks / click_count | 15,125 / 15,125 | **228,965 / 228,965** |
| Failed jobs | — | **0** |

The lower redirect number is expected: in 04 the server mostly **enqueued**
(141 writes/s), and the 684k backlog was the difference. In 05 it enqueues **and
writes** at the same rate, with the queue empty.

### Isolated drain (worker only, no API, no k6)

**200,000 clicks (authoritative run):**

| Metric | Value |
|---|---:|
| Enqueue time (setup, not capacity) | 17.3 s |
| Drain time | 55.7 s |
| Median rate after 5 s warm-up | **~3,792 clicks/s** |
| First half → second half | 3,748 → 3,623 /s |
| clicks / click_count | 200,000 / 200,000 |

An earlier 50k run reported ~3,306/s; the 200k run showed that was **start-up
skew** — steady state is ~3.6–3.8k/s. The ~3% drift between halves is treated as
noise/table growth, not a trend.

### Direct batch writes (no BullMQ)

| Metric | Value |
|---|---:|
| Clicks | 50,000 |
| Time | 2.6 s |
| Rate | **~19,300 rows/s** |
| clicks / click_count | 50,000 / 50,000 |

## Gain vs previous

| Metric | 04 (no batching) | 05 (batching) | Change |
|---|---:|---:|---:|
| Worker write rate | ~141 clicks/s | ~3,792 clicks/s | **~26×** |
| Queue after redirect run | 684,446 | **0** | drained |
| Redirect end-to-end | 8,674 req/s (enqueue only) | 2,860 req/s (real writes) | lower, on purpose |
| Batch SQL alone | — | ~19,300 rows/s | new measurement |

## What it means

- **The database is no longer the bottleneck.** Batched SQL does ~19.3k rows/s;
  the worker pipeline tops out near 3.7k clicks/s. The gap is the queue
  transport, not Postgres.
- **BullMQ's per-job work is the limiter above ~3.7k/s.** Each job moves
  wait → active → completed with its own Lua scripts and lock handling. Batching
  removed the per-click *SQL* cost, not the per-click *queue* cost.
- **The 2.86k/s end-to-end figure is pessimistic.** API, k6, Redis, Postgres and
  the worker shared one machine.
- **Batching is what made the queue a win.** Without it the worker (141/s) was
  slower than the old synchronous path (118/s) and the backlog exploded.

## Limitations

- **At-most-once:** a crash can lose the in-flight batch (≤ 500 clicks).
- **Eventual consistency:** stats lag by up to `flushMs` (~100 ms).
- Single machine; one hot link; synthetic no-think-time traffic. These are
  ceilings for this box.
- The isolated drain and direct-SQL numbers come from a one-off script; the
  method is now in `drain-probe.ts`, but the figures themselves were not re-run.
- The 19.3k rows/s SQL figure varies with machine state (page cache, Docker VM);
  report 06 recorded ~26.5k on a quieter run with the same statement.

## Reproduce

```bash
npm run build
docker compose up -d postgres redis

./load-test/run.sh redirect

DB_NAME=url_shortener_loadtest REDIS_URL=redis://localhost:6379/2 \
  npx tsx load-test/drain-probe.ts 200000
DB_NAME=url_shortener_loadtest REDIS_URL=redis://localhost:6379/2 \
  npx tsx load-test/drain-probe.ts --sql 50000
```

## What came next

[06 — Redis list transport](./06-redis-list-transport.md): the hypothesis in
this report was that BullMQ's per-job work capped the pipeline. Replacing it with
`RPUSH` / `BLMPOP ... COUNT` lifted redirects from ~2.9k to **~10k req/s** and the
worker from ~3.8k to **~18.3k clicks/s**.
