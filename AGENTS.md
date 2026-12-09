# AGENTS.md

URL shortener API with JWT auth, refresh tokens, email verification, password
reset, Redis caching, a Redis-list click queue, and k6 load tests. Keep changes
small, tested, and consistent with existing code.

## Working with the maintainer
- The maintainer is learning backend engineering. Optimize for understanding,
  not cleverness.
- Explain the concept in plain language and confirm it landed before writing
  code.
- Write small, readable code. Prefer explicit names and short functions over
  abstractions.
- Never paste large code blocks into chat. Write code to files, then summarize
  what changed and why.
- Work in one milestone at a time. After each, run `npm run typecheck` and
  `npm test`, then explain the result simply.
- Call out tradeoffs instead of hiding them.

## Stack
- Node 26, TypeScript (ESM, `"type": "module"`, `module: nodenext`)
- Express 5, `pg` (raw SQL), `zod` v4
- `argon2` for passwords, `jsonwebtoken` for access tokens, `resend` for email
- `ioredis` for the optional Redis read cache and the click queue (a plain
  Redis list, no queue library)
- vitest + supertest for tests, k6 for load tests

## Commands
| Task                | Command                         |
| ------------------- | ------------------------------- |
| Dev server          | `npm run dev`                   |
| Click worker (dev)  | `npm run worker`                |
| Click worker (built)| `npm run worker:start`          |
| Typecheck           | `npm run typecheck`             |
| Tests               | `npm test`                      |
| Watch tests         | `npm run test:watch`            |
| Build               | `npm run build`                 |
| Run migrations      | `npm run migrate`               |
| Mixed load test     | `./load-test/run.sh`            |
| Redirect load test  | `./load-test/run.sh redirect`   |
| Load test, no Redis | `NO_REDIS=1 ./load-test/run.sh` |

Always run `npm run typecheck` and `npm test` after behavior changes. Tests
require PostgreSQL **and** Redis running (`docker compose up -d postgres redis`).

## Layout
```
src/
  app.ts            Express app (routers + error handler)
  server.ts         entry: email provider, server start, graceful shutdown
  config.ts         zod-validated env, exports `config`
  db/               pool + migration runner
  routes/           auth.routes.ts, links.routes.ts, user.routes.ts
  services/         links, stats, clickQueue, emailVerification, passwordReset
  schemas/          zod request schemas
  middleware/       authenticate.ts (JWT)
  lib/              cache.ts, clickQueue.ts, clickConsumer.ts, url.ts, tokens.ts, email/{sender,resend,factory}.ts
  workers/          clickWorker.ts (separate process)
  types/            express.d.ts (req.userId)
migrations/         numbered SQL, applied in filename order
tests/              vitest suites + helpers
load-test/          mixed.js, redirect.js, capacity.js (k6), seed.ts,
                    drain-probe.ts, run.sh, results/, README.md
```

## Conventions
- 4-space indent, double quotes, semicolons, named exports.
- ESM imports must end in `.js` (e.g. `import { pool } from "../db/pool.js"`).
- Strict TS is on, including `noUncheckedIndexedAccess` and
  `exactOptionalPropertyTypes`. Avoid `any`; narrow `unknown`.
- Validate all request input with zod; route handlers call `next(zodError)`.
- Env is validated only in `src/config.ts`; never read `process.env` elsewhere.
  (Load-test scripts under `load-test/` are the exception.)
- SQL must be parameterized (`$1`, `$2`) — never string-concatenate values.
- Route-specific responses use `{ message }`; the global error handler uses
  `{ error }`.

## Auth rules
- Access tokens: JWT, 15 min (`ACCESS_TOKEN_TTL`).
- Refresh tokens: opaque, stored only as SHA-256 hash, rotated on refresh.
- Passwords hashed with argon2.
- Login requires `is_email_verified = TRUE` (403 otherwise).
- Email verification and password reset tokens are single-use and stored hashed.
- Password reset revokes all refresh tokens for the user.
- Unknown email / wrong password return the same 401 (no account enumeration).

## Email
- Always send through `sendEmail()` from `src/lib/email/sender.ts`.
- Providers are selected in `src/server.ts` via `createEmailSender()`.
- Tests must override with the in-memory sender; never call Resend in tests.
- Sending is fire-and-forget after the DB commit; log failures, don't throw.

## Database & migrations
- Add a new numbered file (e.g. `008_add_x.sql`); never edit an applied migration.
- `schema_migrations` tracks applied files; run `npm run migrate`.
- `links.id` is `BIGSERIAL` (pg returns it as a string); `users.id` is UUID.
- Foreign keys: `links.user_id → users(id) ON DELETE CASCADE`,
  `clicks.link_id → links(id) ON DELETE CASCADE`.

## Link routes
- `POST /shorten` uses `optionalAuth`: no token → anonymous link
  (`user_id NULL`); valid token → owned link; invalid token → 401.
- Custom aliases require login (anonymous `?alias=` → 401).
- `GET /links`, `DELETE /links/:id`, `GET /links/:id/stats` require JWT.
- `GET /stats/overview` requires JWT.
- `GET /:code` is public and MUST be registered last (it is a catch-all).
- New reserved top-level paths go in `RESERVED_WORDS` in `links.schema.ts`.

## Redis caching (`src/lib/cache.ts`, `links.service.ts`)
Redis is an **optional read cache**. It must never break a request:
- Single shared client in `src/lib/cache.ts`, created from `config.redis.url`
  with `maxRetriesPerRequest: 1`, `enableOfflineQueue: false`,
  `connectTimeout: 1000`, and an `error` listener.
- Every cache helper catches its own errors and returns a safe fallback; callers
  fall back to Postgres. Never let a Redis failure propagate.
- Config: `REDIS_URL`, `CACHE_TTL_SECONDS` (3600), `NOT_FOUND_TTL_SECONDS` (30).
- Key format: `link:<shortCode>`. Values are JSON. (The click queue uses
  `clicks:queue` — a separate key, no collision.)

`resolveLink` is cache-aside:
- Found entry: `{ status: "found", id, originalUrl, expiresAt }` where
  `expiresAt` is epoch milliseconds (or `null`).
- TTL is clamped to the link's remaining lifetime; expired links are never cached.
- On a cache hit, re-check `expiresAt`; if just expired, `DEL` and return
  `expired`.
- Unknown codes: `{ status: "not_found" }` with the short TTL, written with
  `SET ... NX` so a concurrent create is never overwritten.
- `createAliasLink` / `createShortLink` **write through** the positive entry
  after insert (this is required because of negative caching, and warms the
  first click).
- `deleteLink` uses `RETURNING short_code` and `cacheDel`s the key.
- Known accepted race: a delete concurrent with an in-flight resolve can
  re-cache the deleted link; bounded by the TTL.

## Click recording (`stats.service.ts`, `clickQueue.service.ts`, `clickConsumer.ts`, `clickDrain.service.ts`, `workers/clickWorker.ts`)
- `recordClick` is **one atomic CTE statement**: `INSERT INTO clicks` plus
  `UPDATE links SET click_count = click_count + 1`. No manual transaction. It is
  now only the fallback path (queue off / Redis not ready).
- `writeClickBatch` writes many clicks in **one statement**: `INSERT ... SELECT
  FROM UNNEST(...)` plus one grouped `UPDATE ... click_count + COUNT(*)` per
  link. An empty batch is a no-op.
- The redirect route calls `enqueueClick` (not `recordClick`) and awaits it: one
  small Redis round trip, and awaiting it lets the sync fallback finish before
  the 302.
- Transport is a **Redis list**, not a queue library: producer `RPUSH
  clicks:queue <json>`, consumer `BLMPOP <blockMs> 1 clicks:queue LEFT COUNT
  <batchSize>`. Producer pushes to the tail, consumer pops from the head, so the
  order is FIFO. One worker process.
- `CLICK_QUEUE_BLOCK_MS` (default 100) is an **idle block**, not an accumulation
  window: `BLMPOP` returns immediately when clicks are queued (up to
  `CLICK_QUEUE_BATCH_SIZE`, default 500) and waits 100 ms only when the list is
  empty. Under load batches are full; under light load partial batches are
  written immediately.
- `drainOnce()` pops one batch, calls `writeClickBatch`, and on failure re-pushes
  the batch once and reports `requeued` so the worker backs off 1 s. Without that
  backoff a failing database becomes a pop/fail/re-push hot loop.
- Queue off (`CLICK_QUEUE_ENABLED=false`) or producer not `ready`: `enqueueClick`
  writes synchronously, so analytics keeps working and the redirect never hangs.
- At-most-once: a popped batch is gone from Redis. A crash can lose at most one
  batch (≤ 500 clicks). Stats are eventually consistent (one pop latency).
- Malformed payloads are logged and skipped; they never crash the worker.
- `server.ts` warms the producer connection without awaiting it, so the first
  redirect after boot does not race the connection (Redis stays optional).
- `load-test/results/06-redis-list-transport.md` measures this transport: redirect
  **~21k req/s** when re-measured on 10 Dec (median of six, 20.2k–23.0k; ~10k in
  the 9 Dec session on the same code), isolated drain **~18.3k clicks/s**, direct
  SQL ~26.5k rows/s, fallback ~111 req/s. The worker is now at ~69% of the SQL
  ceiling, so the database is the limiter, not the transport.

## Testing
- Tests use the separate DB from `.env.test` (`url_shortener_test`) and Redis
  index `/1` (`REDIS_URL=redis://localhost:6379/1`).
- `tests/global-setup.ts` runs migrations; `tests/setup.ts` waits for Redis
  `ready`, truncates tables, and `flushdb()`s per test, then `quit()`s.
- Never point tests at Redis `/0` — that would wipe the dev cache.
- `tests/links/redirect.test.ts` covers redirect behaviour plus the cache
  (hit, create-overwrites-negative, delete-invalidation).
- `tests/setup.ts` sets `CLICK_QUEUE_ENABLED=false`, so the suite uses the
  synchronous click path and needs no worker. `tests/clicks/batch.test.ts`
  covers `writeClickBatch`; `tests/clicks/queue.test.ts` covers the list
  transport (push/pop, drain, partial batch, malformed payload, failure requeue).
- Tests are arranged by feature: `tests/auth/`, `tests/links/`, `tests/clicks/`,
  plus `tests/app.test.ts`. Shared setup lives in `tests/helpers/` (`auth.ts`,
  `links.ts`, `email.ts`); prefer those over hand-rolled request or SQL helpers.
- `npm run typecheck` also typechecks `tests/` through `tsconfig.test.json`.
- Use `tests/helpers/auth.ts` (`createTestUser`, `registerUser`) instead of
  hand-rolling auth in tests.
- Prefer plain functions over `vi` mocks; inject behavior via parameters or
  `setEmailSender`.
- `fileParallelism` is false because tests share one database.

## Load testing (`load-test/`)
- `mixed.js`, `redirect.js` and `capacity.js` are **k6, therefore `.js`** — k6
  runs its own JS engine, not Node/TS. `seed.ts` is TypeScript because it runs
  under `tsx`; `run.sh` is bash.
- Three profiles, all written for this project (not product requirements):
  `./load-test/run.sh` runs the *mixed* profile — a plausible traffic mix we
  made up to catch regressions; `./load-test/run.sh redirect` runs the
  hot-redirect capacity profile (no think time, one hot code, ramp 20→100 VUs);
  `./load-test/run.sh capacity` holds fixed VU stages (`CAPACITY_VUS`, default
  `100 200 300`; `STAGE_DURATION`, default `40s`). `NO_REDIS=1` works with any of
  them.
- `mixed.js` measures behavior under a realistic mix; `redirect.js` and
  `capacity.js` measure the ceiling of the hot redirect path (ramp vs steady
  state). Keep all three — they answer different questions.
  None defines what the app must do; the app is not built to satisfy them.
- Isolated: DB `url_shortener_loadtest` (dropped/recreated each run), Redis
  index `/2`, server on port `3100`, `EMAIL_PROVIDER=console` (no real mail).
- `run.sh` starts a click worker alongside the server (skipped with
  `NO_REDIS=1`), then after k6 reports `LLEN clicks:queue`, waits up to
  `DRAIN_TIMEOUT_SECONDS` (default 120) for the list to empty, sleeps briefly so
  the in-flight batch commits, prints the drained count and rate, and prints
  `clicks` rows vs `SUM(links.click_count)`.
- Never touches the dev DB or Redis `/0`. Server logs go to
  `/tmp/url-shortener-loadtest.log`, worker logs to
  `/tmp/url-shortener-click-worker.log`.
- Traffic mix: 45% hot redirect, 25% long-tail redirect, 5% 404, 10% anonymous
  create, 5% alias create, 10% dashboard. Ramp 20→50 VUs over ~90s.
- Per-scenario thresholds (not custom Trends) are what make each scenario appear
  in the k6 summary; keep a threshold per `name` tag.
- Recorded results live in `load-test/results/`, one self-contained report per
  step: `01-read-cache-single-endpoint.md` (+25% at 10 VUs),
  `02-mixed-workload-cache-on-vs-off.md` (no benefit at 50 VUs; write-bound),
  `03-pre-queue-redirect-ceiling.md` (~118 req/s, p95 919 ms),
  `04-queue-without-batching.md` (8.7k req/s enqueued, worker 141/s, 684k
  backlog), `05-batched-writes-bullmq.md` (worker 3.8k clicks/s, SQL 19.3k
  rows/s), and `06-redis-list-transport.md` (~10k req/s on 9 Dec, 18.3k clicks/s,
  SQL 26.5k rows/s — current design; re-measured ~21k req/s on 10 Dec, same code).
  Treat small deltas between runs as noise.
- `mixed.js` is a **realism/regression test, not the throughput target** — it is
  generator-bound (~43 req/s). `redirect.js` and the isolated drain measure
  capacity.
- Findings: at 50 VUs the mixed workload is **write-bound** (click row lock), so
  the read cache shows little/no benefit; at 10 VUs on a single endpoint the
  cache gave ~+25% throughput. `redirect_hot` can be slower than
  `redirect_tail` due to hot-row contention. Queueing alone decoupled the
  redirect but lowered write capacity (141/s); batching raised it ~26x. With
  BullMQ the DB was not the limit — its per-job Redis work was (~3.7k/s), which
  is why the transport was replaced by a Redis list. With the list the redirect
  reached ~10k req/s on 9 Dec and ~21k req/s when re-measured on 10 Dec (same
  code, faster box state), and the worker does ~18.3k clicks/s, so the limit moved
  to Postgres writes (~26.5k rows/s ceiling today).

### Current capacity (final; re-measured 10 Dec 2026, one box)

| Layer | Number |
|---|---:|
| Hot redirect, Redis list (median of 6, 10 Dec) | **~21,000 req/s** (20,212–22,954), avg 2.2 ms, p95 ~4 ms |
| Hot redirect, 9 Dec session (same code, slower box state) | ~10,009 req/s (9,286 / 10,009 / 11,124), p95 ~8 ms |
| Click ingestion, worker isolated | **~18,250 clicks/s** (peak 19,500) |
| Direct batched SQL | ~26,500 rows/s |
| Redirect, Redis down / queue off | ~111 req/s, 0% failures |
| Mixed profile | 42.3 req/s (generator-bound probe) |

The two redirect rows are the same code on the same laptop on different days; the
gap is machine state (power profile, clocks, background load), not a code change.
Redirect throughput doubled while latency halved at the same concurrency, which is
the signature of a faster box, not a different test. Only compare same-session,
paired runs.

Progress: 118 req/s (click write awaited) → 2,860 (BullMQ + batching) → ~10,000
(Redis list, 9 Dec) → **~21,000 (10 Dec, faster box state)**. The worker is at
~69% of the SQL ceiling, so Postgres writes are the next limit. Details and
caveats: `load-test/results/06-redis-list-transport.md`.

Rejected after measurement (do not retry without a new reason): epoch-ms
`bigint[]` click timestamps (+2–3%, noise), dropping
`clicks_link_id_clicked_at_idx` (+3.5% on the redirect, noise; only pays off with
many links spread over time), Redis AOF/RDB off (throughput unchanged), k6 CPU
pinning (noise).

## Current design and next planned work
Click ingestion now uses a Redis list with atomic multi-pop instead of BullMQ —
see the Click recording section and
`load-test/results/06-redis-list-transport.md`. Measured: redirect ~21k req/s
(median of 6 on 10 Dec; ~10k in the 9 Dec session on the same code), worker
~18.3k clicks/s, SQL ~26.5k rows/s. Do not optimize further without a measurement
that demands it.

If click ingestion ever needs more than ~18k/s, the lever is now **Postgres
writes**, not the transport: larger batches, `COPY`, reviewing the
`clicks (link_id, clicked_at)` index cost, or partitioning. On the request side
the next levers are the redirect path (combine the cache `GET` and the `RPUSH` in
one Lua call, or run more app processes).

Honest tradeoffs of the current design: at-most-once (a crash can lose the
in-flight batch), stats eventually consistent (~100 ms), and a second process to
operate. BullMQ's retries and job history are gone, but they were unused
(`attempts: 1`), so nothing that was relied on was lost.

## Security — do not
- Print, log, or commit `.env` / `.env.test` values or tokens.
- Return `password_hash` or raw tokens in responses.
- Concatenate user input into SQL.
- Weaken the generic auth error messages.

## Gotchas
- `config.ts` fails fast: `JWT_SECRET` is required, and `EMAIL_PROVIDER=resend`
  also requires `RESEND_API_KEY` + `MAIL_FROM`.
- Changing `.env` needs a server restart (`tsx watch` doesn't watch env files).
- Redis is optional: when down, requests fall back to Postgres and ioredis logs
  `Redis error: connection failed`. Use `redis.disconnect()` on shutdown —
  `redis.quit()` rejects while offline.
- Click queue producer: check the client's `status === "ready"` before `RPUSH`.
  With `enableOfflineQueue: false` the command rejects while disconnected, and
  the caller falls back to `recordClick`, so a redirect never hangs.
- The consumer connection needs `maxRetriesPerRequest: null` because `BLMPOP`
  blocks; the producer uses `maxRetriesPerRequest: 1`. Do not share one
  connection between them.
- Shutdown is bounded by `CLICK_QUEUE_BLOCK_MS`: the worker finishes its
  in-flight batch, then closes Redis and the pool.
- The worker is a separate process (`npm run worker`). Running only
  `npm run dev` still answers redirects, but clicks pile up in Redis until a
  worker runs.
- `buildShortUrl` lives in `src/lib/url.ts`, not `links.service.ts`, so the
  worker can import stats code without creating a cache Redis client. It
  hardcodes `http://localhost:${config.port}` and ignores `APP_BASE_URL`.
- Do not `source .env` in bash scripts; values with spaces break. Load creds via
  `config.ts` and override only the needed vars (as `load-test/run.sh` does).
- `onboarding@resend.dev` only delivers to the Resend account's own email.
- Don't touch `node_modules/` or `dist/`.
