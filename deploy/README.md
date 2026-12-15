# Deploy dstag

Run these commands from the repository root. Use [Docker Compose](../docker-compose.yml) for a local workspace or the [Helm chart](helm/dstag/) for Kubernetes.

## Docker Compose

Start PostgreSQL, the API and the web client. Create a local account using a password of at least 12 characters.

```bash
docker compose up --build -d --wait
read -rs -p "Password: " DS_PASSWORD
export DS_PASSWORD
docker compose exec -e DS_PASSWORD -e DS_NAME=Alice -e DS_EMAIL=alice@example.test server dstag add-user
unset DS_PASSWORD
```

Open [DS Chat](http://localhost:8080) and sign in as `alice@example.test`. Set `WEB_PORT` before startup to change the port. Run `docker compose down` to stop the services and keep your data.

## Kubernetes

Create a Secret named `dstag-db` with a `password` key in the release namespace. Put your HTTPS ingress and [sign-in settings](../docs/configuration.md#sign-in) in a local values file.

```bash
helm upgrade --install dstag deploy/helm/dstag --wait \
  --set postgresql.auth.existingSecret=dstag-db \
  -f values.local.yaml
```

For an existing database, set `postgresql.enabled=false` and `externalDatabase.existingSecret` to a Secret containing the connection URL under `url`. See [chart values](helm/dstag/values.yaml) for image, storage and ingress options.

## Verify the installation

Sign in and create a Channel. To have DS respond to mentions or delegate work, [configure the assistant and workers](../docs/configuration.md#assistant).
