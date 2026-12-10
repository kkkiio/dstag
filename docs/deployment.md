# Deployment: Raspberry Pi k3s MVP

This document describes how to build and deploy ds-tag to a Raspberry Pi
k3s cluster. The MVP deploys two services:

- **server** (`@ds-tag/server`) — control-plane HTTP API that also embeds the
  scheduler and router runtimes (see `AGENTS.md`). There is intentionally no
  separate scheduler deployment.
- **web** (`@ds-tag/web`) — Vite/React static bundle served by nginx, which
  also reverse-proxies `/api/*` to the server service.

`@ds-tag/gateway` has no runnable source yet; its Dockerfile is a placeholder
and the chart does not deploy it.

## Prerequisites

- A machine with Docker buildx and network access to GHCR (build host — a Mac
  or PC is fine; building on the Pi is slow but possible).
- A k3s cluster on the Pi (`kubectl` configured).
- A storage provisioner on the cluster (k3s ships `local-path`; works out of
  the box).
- A GHCR personal access token with `write:packages` for pushing, and a
  `read:packages` token or public packages for pulling.

## 1. Build arm64 images

All Dockerfiles build from the repository root context and are
linux/arm64-compatible (node, nginx-unprivileged and postgres all publish
arm64 manifests).

```bash
REGISTRY=ghcr.io/<your-user>
TAG=0.1.0   # or a git sha: TAG=$(git rev-parse --short HEAD)

# Server
docker buildx build \
  --platform linux/arm64 \
  -f apps/server/Dockerfile \
  -t $REGISTRY/ds-tag/server:$TAG \
  --push .

# Web
docker buildx build \
  --platform linux/arm64 \
  -f apps/web/Dockerfile \
  -t $REGISTRY/ds-tag/web:$TAG \
  --push .
```

Notes:

- `--push` is required when the build host is not arm64 (buildx cannot load
  foreign-platform images into the local docker daemon). If you are building
  directly on the Pi you can use `--load` instead.
- Multi-arch: add `linux/amd64` to `--platform` if you also run the chart on
  amd64.

### Digest pinning (recommended)

After pushing, record the digest and pin it in the release:

```bash
docker buildx imagetools inspect $REGISTRY/ds-tag/server:$TAG
# -> copy "Digest: sha256:..."

helm upgrade --install ds-tag deploy/helm/ds-tag \
  --set global.imageRegistry=ghcr.io/<your-user> \
  --set server.image.digest=sha256:<digest> \
  --set web.image.digest=sha256:<digest>
```

`scripts/build-arm64-images.sh` wraps the buildx commands above.

## 2. Create secrets

Secrets are never committed to git. Create them imperatively, via your own
sealed-secrets/ESO flow, or via a local-only values file.

App secret (agent provider credentials):

```bash
kubectl create namespace ds-tag
kubectl -n ds-tag create secret generic ds-tag-app \
  --from-literal=DEEPSEEK_API_KEY='<redacted>' \
  --from-literal=DEVIN_SERVICE_TOKEN='<redacted>' \
  --from-literal=DEVIN_ORG_ID='<redacted>'        # optional
```

Postgres credentials — either an existing secret:

```bash
kubectl -n ds-tag create secret generic ds-tag-postgres \
  --from-literal=password='<redacted>'
```

or pass a password at install time (`postgresql.auth.password`), which makes
the chart render the Secret. Prefer the pre-created secret.

GHCR pull secret (if packages are private):

```bash
kubectl -n ds-tag create secret docker-registry ghcr-pull \
  --docker-server=ghcr.io \
  --docker-username=<user> \
  --docker-password='<redacted>'
```

For the free SWE-2.1 worker (`WORKER_BACKEND=devin-acp`), the server image
includes the pinned Linux arm64 Devin CLI bundle, but the CLI still needs the
user's interactive cloud credentials. Create the auth secret from the local
files without committing them:

```bash
kubectl -n ds-tag create secret generic devin-cli-auth \
  --from-file=credentials.toml=$HOME/.local/share/devin/credentials.toml \
  --from-file=config.json=$HOME/.config/devin/config.json
```

Then set `server.devinCliSecret=devin-cli-auth`,
`server.env.WORKER_BACKEND=devin-acp`, and optionally
`server.env.DEVIN_WORKER_MODEL=swe-2-1-high`. The `devin` CLI stores logs and
runtime state in the writable home directory; only the two auth files are
mounted read-only.

## 3. Install / upgrade

```bash
helm upgrade --install ds-tag deploy/helm/ds-tag \
  --namespace ds-tag --create-namespace \
  --set global.imageRegistry=ghcr.io/<your-user> \
  --set global.imagePullSecrets[0]=ghcr-pull \
  --set imageTag=$TAG \
  --set server.secrets.existingSecret=ds-tag-app \
  --set server.devinCliSecret=devin-cli-auth \
  --set server.env.WORKER_BACKEND=devin-acp \
  --set server.env.DEVIN_WORKER_MODEL=swe-2-1-high \
  --set postgresql.auth.existingSecret=ds-tag-postgres
```

Render without installing to verify:

```bash
helm template ds-tag deploy/helm/ds-tag --namespace ds-tag \
  --set postgresql.auth.password=dummy | less
```

What the chart installs:

| Resource                 | Purpose                                                       |
| ------------------------ | ------------------------------------------------------------- |
| Deployment `*-server`    | API + embedded scheduler/router, PVC-mounted `JOURNAL_DIR`    |
| Deployment `*-web`       | nginx static site + `/api/` proxy to the server service       |
| StatefulSet `*-postgres` | PostgreSQL 16 (alpine, arm64) + headless + ClusterIP services |
| Job `*-migrate`          | waits for the database, then applies `migrations/schema.sql`  |
| PVCs                     | server journals + postgres data (k3s `local-path` default)    |
| Secrets                  | optional chart-rendered app/postgres secrets                  |
| Ingress                  | optional, disabled by default                                 |

The migration Job copies `schema.sql` out of the server image (which the
Dockerfile bakes in at `/app/migrations/schema.sql` from
`packages/control-plane/migrations/schema.sql`) into a shared volume, then
runs `psql -f` from the postgres image. There is no duplicated schema file in
the chart. The server also applies the same idempotent schema itself at
startup via `schemaSqlPath` (the Dockerfile additionally copies `migrations/`
into the deployed `node_modules/@ds-tag/control-plane/`, where that path
resolves), so the Job is belt-and-suspenders and can be disabled with
`migrations.enabled=false`.

Server env vars consumed by `apps/server/src/config.ts`: `PORT`,
`DATABASE_URL` (falls back to embedded PGlite persisted at
`DS_TAG_PGLITE_DIR` when unset), `ROUTER_JOURNAL_DIR`, `ROUTER_POLL_MS`,
`SCHEDULER_POLL_MS`, `ROUTER_POLICY_VERSION`, `WORKER_BACKEND`
(`local`/`devin`/`devin-acp`), `DEVIN_WORKER_MODEL`, `DEVIN_SERVICE_TOKEN`
(or `DEVIN_API_KEY`) + `DEVIN_ORG_ID` for the billed REST backend, and
`DEEPSEEK_API_KEY`. Extra vars can be injected via the
`server.env` map or the app secret.

### External database

```bash
helm upgrade --install ds-tag deploy/helm/ds-tag \
  --set postgresql.enabled=false \
  --set externalDatabase.existingSecret=my-db-secret \
  --set externalDatabase.secretKey=url   # key holding postgres://... URL
```

## Raspberry Pi caveats

- Storage: prefer a PVC on an SSD/NVMe or NFS over SD card for postgres data.
  k3s `local-path` is fine for the MVP.
- Resources: defaults are sized for a Pi 4/5 (~128–512Mi per pod). Tighten or
  raise via `server.resources`, `postgresql.resources`, etc.
- Images: every referenced image must be arm64 — the Dockerfiles here are
  safe, but if you swap base images re-check `--platform linux/arm64`.
- The journal PVC is `ReadWriteOnce`, so the server Deployment uses
  `strategy: Recreate` and `replicaCount: 1`. Do not scale the server above 1
  on a single RWO volume.
- SD-card wear: consider `server.persistence.size`/`postgresql.persistence.size`
  modest and enable log rotation in k3s.

## Ingress / networking

`ingress.enabled=false` by default — use `kubectl port-forward`:

```bash
kubectl -n ds-tag port-forward svc/ds-tag-web 8080:80
kubectl -n ds-tag port-forward svc/ds-tag-server 3000:80
```

When enabling ingress, the web pod already proxies `/api/*` to the server
in-cluster, so a single host and a single backend (`/ -> web`) is all that is
required:

```yaml
ingress:
  enabled: true
  className: traefik # k3s default
  host: ds-tag.home.arpa
```

The browser therefore only ever talks same-origin: `/` serves the SPA and
`/api/*` is forwarded by nginx to `http://<release>-server` with the path
preserved (matching the `vite.config.ts` dev proxy), so API routes are
expected under the `/api` prefix. Override the upstream with
`web.apiUpstream`.

## Relationship to Flux GitOps

The user's clusters are normally managed by a Flux GitOps repository
(`HelmRepository`/`HelmRelease` manifests per app). This chart is packaged as
a plain OCI-unaware Helm chart under `deploy/helm/ds-tag` so the MVP can be
installed imperatively with `helm upgrade --install` before GitOps wiring
exists.

Migration path when promoting to GitOps:

1. Publish the chart: `helm package deploy/helm/ds-tag` then
   `helm push ds-tag-<v>.tgz oci://ghcr.io/<your-user>/charts` (or keep it in
   the repo and reference it via a `HelmRelease` with
   `spec.chart.spec.sourceRef` to a `GitRepository`).
2. In the Flux repo, add an `OCIRepository`/`HelmRepository` +
   `HelmRelease` whose `values` mirror the `helm upgrade --set` flags above.
3. Keep secrets out of the Flux repo — continue creating them imperatively,
   or adopt SOPS/ExternalSecrets; `existingSecret` fields are designed for
   exactly that.
4. Pin `server.image.digest`/`web.image.digest` in the `HelmRelease` values;
   update them via your image-automation or CI flow.

Until then, `helm upgrade --install` from this repo is the supported MVP path.

## Local smoke test

`docker compose up --build` builds server+web, starts postgres, applies the
schema, and serves the UI at http://localhost:8080 (API at :3000). Local-only
defaults are used for the dev DB password; real API keys are only read from
your shell env (`DEEPSEEK_API_KEY`, `DEVIN_SERVICE_TOKEN`, `DEVIN_ORG_ID`).
