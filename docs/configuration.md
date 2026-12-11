# Configuration

## Authentication

DS Chat uses email magic links for bootstrap sign-in; after signing in, users can register a passkey from the account menu and use that passkey for later sign-ins.

For email delivery, configure `AUTH_SMTP_URL` and `AUTH_EMAIL_FROM` before starting the server.

Production deployments should also set a stable `BETTER_AUTH_SECRET`, the public `BETTER_AUTH_URL`, and `BETTER_AUTH_TRUSTED_ORIGINS` for every frontend origin.
When the frontend and API use sibling hosts, set `BETTER_AUTH_PASSKEY_RP_ID` to their shared passkey relying-party domain.

The local Docker Compose setup falls back to writing magic links to the server log when SMTP is not configured:

```bash
docker compose logs -f server
```

Embedded PGlite mode remains an unauthenticated local-development mode.
