# AGENTS.md

URL shortener API with JWT auth, refresh tokens, email verification, and
password reset. Keep changes small, tested, and consistent with existing code.

## Stack
- Node 26, TypeScript (ESM, `"type": "module"`, `module: nodenext`)
- Express 5, `pg` (raw SQL), `zod` v4
- `argon2` for passwords, `jsonwebtoken` for access tokens, `resend` for email
- vitest + supertest for tests

## Commands
| Task            | Command              |
| --------------- | -------------------- |
| Dev server      | `npm run dev`        |
| Typecheck       | `npm run typecheck`  |
| Tests           | `npm test`           |
| Watch tests     | `npm run test:watch` |
| Build           | `npm run build`      |
| Run migrations  | `npm run migrate`    |

Always run `npm run typecheck` and `npm test` after behavior changes.

## Layout
```
src/
  app.ts            Express app (routers + error handler)
  server.ts         entry: wires email provider, starts server
  config.ts         zod-validated env, exports `config`
  db/               pool + migration runner
  routes/           auth.routes.ts, links.routes.ts
  services/         links, emailVerification, passwordReset
  schemas/          zod request schemas
  middleware/       authenticate.ts (JWT)
  lib/              tokens.ts, email/{sender,resend,factory}.ts
  types/            express.d.ts (req.userId)
migrations/         numbered SQL, applied in filename order
tests/              vitest suites + helpers
```

## Conventions
- 4-space indent, double quotes, semicolons, named exports.
- ESM imports must end in `.js` (e.g. `import { pool } from "../db/pool.js"`).
- Strict TS is on, including `noUncheckedIndexedAccess` and
  `exactOptionalPropertyTypes`. Avoid `any`; narrow `unknown`.
- Validate all request input with zod; route handlers call `next(zodError)`.
- Env is validated only in `src/config.ts`; never read `process.env` elsewhere.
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
- Add a new numbered file (e.g. `007_add_x.sql`); never edit an applied migration.
- `schema_migrations` tracks applied files; run `npm run migrate`.
- `links.id` is `BIGSERIAL` (pg returns it as a string); `users.id` is UUID.
- Foreign keys: `links.user_id → users(id) ON DELETE CASCADE`.

## Link routes
- `POST /shorten` uses `optionalAuth`: no token → anonymous link
  (`user_id NULL`); valid token → owned link; invalid token → 401.
- Custom aliases require login (anonymous `?alias=` → 401).
- `GET /links`, `DELETE /links/:id` require JWT.
- `GET /:code` is public and MUST be registered last (it is a catch-all).
- New reserved top-level paths go in `RESERVED_WORDS` in `links.schema.ts`.

## Testing
- Tests use the separate DB from `.env.test` (`url_shortener_test`).
- `tests/global-setup.ts` runs migrations; `tests/setup.ts` truncates tables.
- Use `tests/helpers/auth.ts` (`createTestUser`, `registerUser`) instead of
  hand-rolling auth in tests.
- Prefer plain functions over `vi` mocks; inject behavior via parameters or
  `setEmailSender`.
- `fileParallelism` is false because tests share one database.

## Security — do not
- Print, log, or commit `.env` / `.env.test` values or tokens.
- Return `password_hash` or raw tokens in responses.
- Concatenate user input into SQL.
- Weaken the generic auth error messages.

## Gotchas
- `config.ts` fails fast: `JWT_SECRET` is required, and `EMAIL_PROVIDER=resend`
  also requires `RESEND_API_KEY` + `MAIL_FROM`.
- Changing `.env` needs a server restart (`tsx watch` doesn't watch env files).
- `onboarding@resend.dev` only delivers to the Resend account's own email.
- Don't touch `node_modules/` or `dist/`.
