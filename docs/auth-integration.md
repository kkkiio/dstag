# Better Auth integration spike

This repository contains a deliberately small Better Auth vertical slice. It is intended to validate the framework integration, not to define the final identity model.

## What is enabled

- The server mounts Better Auth at `/api/auth/*` when `DATABASE_URL` is configured.
- Email-first sign-in uses the Magic Link plugin.
- The development `sendMagicLink` implementation writes the complete sign-in URL to the server log. That URL is a credential; this implementation is not suitable for production email delivery.
- The Passkey plugin is configured with its default relying-party derivation from `BETTER_AUTH_URL`.
- `apps/dschat/src/lib/auth-client.ts` creates a browser client with the magic-link and passkey client plugins. No login UI is wired yet.

## Required configuration

```sh
DATABASE_URL=postgres://dstag:dstag_local_dev@localhost:5432/dstag
BETTER_AUTH_SECRET=replace-with-openssl-rand-base64-32
BETTER_AUTH_URL=http://localhost:3000
BETTER_AUTH_TRUSTED_ORIGINS=http://localhost:5173
```

`BETTER_AUTH_SECRET` should be generated with `openssl rand -base64 32`. If it is absent, the server uses a random process-local secret so development startup remains safe, but auth data depending on that secret does not survive restart.

When `DATABASE_URL` is absent, the existing embedded PGlite fallback still starts the application server, but `/api/auth/*` is not mounted. The auth spike intentionally requires PostgreSQL because Better Auth owns a separate `pg.Pool` in this slice.

## Schema

`migrations/better-auth.sql` contains the Better Auth core tables plus the passkey table. It was produced with Better Auth 1.7.30's PostgreSQL migration compiler (`getMigrations(...).compileMigrations()`, the same migration builder used by the Better Auth CLI) against an empty PostgreSQL-compatible database, then formatted and made startup-idempotent with `IF NOT EXISTS`.

The server applies these files in order at startup:

1. `migrations/dstag.sql`
2. `migrations/better-auth.sql`
3. `migrations/dschat.sql`

The Docker Compose migration container and Helm migration job apply the same files in the same order. The static SQL is sufficient for a fresh spike database, but it is not a long-term migration framework: `IF NOT EXISTS` does not add future missing columns or indexes to pre-existing tables.

## Explicit non-goals in this spike

- No application-level authorization or actor provisioning beyond Better Auth users
- No login, passkey enrollment, or account-management UI
- No production email sender
- No authorization or permission enforcement for application API routes
- No custom passkey relying-party or multi-origin production configuration

## References

Implementation choices follow the official Better Auth documentation:

- <https://better-auth.com/docs/installation>
- <https://better-auth.com/docs/integrations/effect>
- <https://better-auth.com/docs/plugins/magic-link>
- <https://better-auth.com/docs/plugins/passkey>
- <https://better-auth.com/docs/concepts/database>
- <https://better-auth.com/docs/adapters/postgresql>
