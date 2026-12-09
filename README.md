# URL Shortener

A URL shortener API built to be measured, not just to work. JWT auth with rotating
refresh tokens, email verification, password reset, a Redis read cache, and an
asynchronous click-ingestion pipeline that batches writes to Postgres.

The interesting part is not the shorten-and-redirect feature. It's the redirect
path: it went from **118 req/s** (click write awaited) to **~21,000 req/s** across
four architectural iterations, with every step measured and documented in
[`load-test/results/`](load-test/results/).

**Stack:** Node 26 · TypeScript (ESM) · Express 5 · Postgres 16 · Redis 7 · zod ·
vitest + supertest · k6

---

## What it does

- Shorten any URL, anonymously or as a signed-in user
- Custom aliases and expiry (login required for aliases)
- Email verification on registration; login is blocked until verified
- Access tokens (15 min JWT) + opaque refresh tokens, rotated on every refresh
- Forgot/reset password with single-use, hashed tokens
- Per-link click stats and a dashboard overview
- Click tracking that never slows down or breaks a redirect

---

## Architecture

```
                                    ┌──────────────┐
   GET /:code  ──────────────────▶  │  Express app │
                                    └──────┬───────┘
                                           │ 1. resolveLink()
                              ┌────────────▼────────────┐
                              │  Redis cache (optional) │
                              │  link:<shortCode>       │
                              └────────────┬────────────┘
                                           │ miss
                                    ┌──────▼──────┐
                                    │  Postgres   │
                                    └─────────────┘

   click tracking (fire-and-forget):
   app ──RPUSH clicks:queue──▶ Redis list ──BLMPOP (≤500)──▶ worker
                                                              │
                              ┌───────────────────────────────┘
                              ▼
                 writeClickBatch(): INSERT ... UNNEST  +  UPDATE click_count
```

The redirect does **one cache lookup and one Redis push**, then answers `302`. The
worker is a separate process; if Redis or the queue is unavailable, the app falls
back to a synchronous write so analytics keeps working and the redirect never
hangs.

---

## Quick start

Requirements: Node 26, Docker.

```bash
git clone https://github.com/vishalthota1808/URL-Shortener.git
cd URL-Shortener
npm install

cp .env.example .env          # then edit JWT_SECRET and set EMAIL_PROVIDER=console
docker compose up -d postgres redis
npm run migrate
npm run dev                   # API on http://localhost:3000
```

Run the click worker in a second terminal (otherwise clicks pile up in Redis):

```bash
npm run worker
```

> `npm run dev` alone still answers redirects and serves the API. Only click
> analytics needs the worker.

Generate a secret with `openssl rand -hex 32`. Set `EMAIL_PROVIDER=console` for
local development — you'll see verification and reset links in the server log
instead of real email.

---

## API

| Method | Path | Auth | Purpose |
|---|---|---|---|
| `POST` | `/auth/register` | — | Create an account, send verification email |
| `GET` | `/auth/verify-email?token=` | — | Verify email (single-use token) |
| `POST` | `/auth/login` | — | Returns `accessToken` + `refreshToken` |
| `POST` | `/auth/refresh` | — | Rotate refresh token, issue new access token |
| `GET` | `/auth/me` | JWT | Current user |
| `POST` | `/auth/logout` | — | Revoke a refresh token |
| `POST` | `/auth/forgot-password` | — | Send a reset email |
| `POST` | `/auth/reset-password` | — | Reset with token; revokes all refresh tokens |
| `POST` | `/shorten` | optional | Create a link (anonymous allowed) |
| `GET` | `/links` | JWT | List your links |
| `DELETE` | `/links/:id` | JWT | Delete your link (`204`) |
| `GET` | `/links/:id/stats` | JWT | Click stats for your link |
| `GET` | `/stats/overview` | JWT | Dashboard totals |
| `GET` | `/:code` | — | Redirect (`302`), `404` unknown, `410` expired |

### Examples

```bash
# Create an anonymous short link
curl -X POST localhost:3000/shorten \
  -H 'content-type: application/json' \
  -d '{"url":"https://example.com/some/long/path"}'
# → {"shortcode":"aB3xY9","short_url":"http://localhost:3000/aB3xY9"}

# Create an owned link with a custom alias (requires a token)
curl -X POST 'localhost:3000/shorten?alias=my-link' \
  -H 'authorization: Bearer <accessToken>' \
  -H 'content-type: application/json' \
  -d '{"url":"https://example.com"}'

# Follow it
curl -i localhost:3000/aB3xY9      # 302, Location: https://example.com/some/long/path

# Login, then list your links
curl -X POST localhost:3000/auth/login \
  -H 'content-type: application/json' \
  -d '{"email":"you@example.com","password":"..."}'

curl localhost:3000/links -H 'authorization: Bearer <accessToken>'
```

Errors use `{ "message": "..." }`; the global error handler uses `{ "error": ... }`.

---

## Configuration

Validated at startup in `src/config.ts` — nothing else reads `process.env`. The
app fails fast if `JWT_SECRET` is missing, or if `EMAIL_PROVIDER=resend` without
`RESEND_API_KEY` and `MAIL_FROM`.

| Variable | Default | Notes |
|---|---|---|
| `PORT` | `3000` | HTTP port |
| `MAX_ATTEMPTS` | `5` | Retries before failing to generate a unique short code |
| `DB_HOST` / `DB_PORT` | `localhost` / `5433` | Compose maps Postgres to 5433 |
| `DB_USER` / `DB_PASSWORD` / `DB_NAME` | — | Required |
| `JWT_SECRET` | — | Required |
| `APP_BASE_URL` | `http://localhost:3000` | Base for short links |
| `EMAIL_PROVIDER` | `console` | `console` or `resend` |
| `REDIS_URL` | `redis://localhost:6379/0` | Optional; falls back to Postgres |
| `CACHE_TTL_SECONDS` | `3600` | Positive-entry TTL, clamped to link expiry |
| `NOT_FOUND_TTL_SECONDS` | `30` | Negative-cache TTL |
| `CLICK_QUEUE_ENABLED` | `true` | `false` = synchronous click writes |
| `CLICK_QUEUE_BATCH_SIZE` | `500` | Clicks per worker batch |
| `CLICK_QUEUE_BLOCK_MS` | `100` | Idle block (not an accumulation window) |

Redis is optional everywhere. Every cache helper catches its own errors and
returns a safe fallback, so a Redis outage degrades throughput, never correctness.

---

## Design decisions

**Cache-aside, with the sharp edges handled.** TTL is clamped to the link's
remaining lifetime, so an expired link is never cached. Unknown codes are cached
briefly with `SET ... NX` so a concurrent create can't be overwritten. Creates
write through the positive entry (required *because* of negative caching). Deletes
invalidate by `short_code`.

**`302`, not `301`.** A permanent redirect is cached by browsers, which would
break click analytics, expiry, and destination changes.

**Refresh tokens are opaque and rotated.** Only a SHA-256 hash is stored. A refresh
atomically revokes the old token and issues a new one, so reuse is detectable.
Password reset revokes every refresh token for that user.

**Login and password reset never reveal accounts.** Unknown email and wrong
password return the same `401`.

**Clicks are at-most-once by design.** The producer `RPUSH`es onto a Redis list;
the worker `BLMPOP`s up to 500 and writes them in one statement. A crash can lose
at most one in-flight batch. Stats are eventually consistent by one pop (~100 ms).
That's a deliberate trade: at ~21k req/s the alternative — waiting for Postgres on
every redirect — is 100× slower.

**Batched writes, one transaction-free statement.** `writeClickBatch` does
`INSERT ... SELECT FROM UNNEST(...)` plus one grouped `UPDATE links SET
click_count = click_count + COUNT(*)`. A failed batch is re-pushed once, then the
worker backs off 1 s so a failing database doesn't become a hot loop.

---

## Performance

Load tests run in an isolated environment: separate database
(`url_shortener_loadtest`), Redis index `/2`, app on `:3100`, console email
sender. They never touch the dev database or cache.

```bash
docker compose up -d postgres redis
./load-test/run.sh redirect      # hot-redirect ceiling
./load-test/run.sh               # realistic mixed workload
./load-test/run.sh capacity      # steady-state stages (100/200/300 VUs)
NO_REDIS=1 ./load-test/run.sh    # synchronous fallback comparison
```

Measured on a single laptop (Intel Core Ultra 5 225H, 14 cores, 15 GiB), with k6,
the app, the worker, Postgres and Redis all on that one box:

| Layer | Result |
|---|---:|
| Hot redirect (Redis list, median of 6) | **~21,000 req/s**, avg 2.2 ms, p95 ~4 ms |
| Click ingestion (worker isolated) | **~18,250 clicks/s** |
| Direct batched SQL (no queue) | ~26,500 rows/s |
| Redirect with Redis down / queue off | ~111 req/s, 0% failures |
| Mixed realistic workload (generator-bound probe) | 42 req/s |

**The journey:** 118 req/s (click write awaited) → 2,860 (BullMQ + batching) →
~10,000 (Redis list) → ~21,000 (same code, faster machine state).

Two honest caveats:

- These are **single-box ceilings, not production forecasts**. An earlier session
  measured 10k req/s on identical code because the machine was in a different
  power/thermal state. Only same-session, paired runs are comparable.
- The redirect profile is deliberately worst-case: one hot link, no think time.
  Realistic traffic in this project is ~42 req/s, so there is a lot of headroom.

Every measurement, including the experiments that were rejected, is written up in
[`load-test/results/`](load-test/results/) with setup, method, results, and
limitations.

---

## Testing

Tests use a separate database and Redis index (see `.env.test`), truncated before
each test.

```bash
docker compose up -d postgres redis
npm test              # vitest (needs Postgres + Redis)
npm run typecheck     # src/ and tests/
```

Suites are organised by feature: `tests/auth/`, `tests/links/`, `tests/clicks/`,
with shared helpers in `tests/helpers/`. Redis being optional means the click
queue is disabled in tests, so the suite covers the synchronous path and the queue
transport separately.

---

## Project layout

```
src/
  app.ts            Express app (routers + error handler)
  server.ts         entry: email provider, server start, graceful shutdown
  config.ts         zod-validated env
  db/               pool + migration runner
  routes/           auth, links, user
  services/         links, stats, click queue, email verification, password reset
  schemas/          zod request schemas
  middleware/       authenticate.ts (JWT, required + optional)
  lib/              cache, click queue, click consumer, url, tokens, email senders
  workers/          clickWorker.ts (separate process)
migrations/         numbered SQL, applied in filename order
tests/              vitest suites + helpers
load-test/          k6 scripts, seed + drain probes, run.sh, results/
```

Conventions (4-space indent, ESM `.js` import suffixes, parameterised SQL only,
`{ message }` responses) are documented in [`AGENTS.md`](AGENTS.md).

---

## Known limitations

- Single process, single box. No clustering or horizontal scaling yet.
- Click stats are eventually consistent and at-most-once; not suitable for billing.
- No rate limiting on auth endpoints.
- No observability beyond logs — no metrics, tracing, or request IDs.
- The Redis list has no dead-letter queue; `LLEN` is the only backpressure signal.

## License

ISC.
