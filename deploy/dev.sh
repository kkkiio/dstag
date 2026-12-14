#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

if [[ ! -x web/node_modules/.bin/vite || ! -d node_modules/@earendil-works/pi-codemode ]]; then
  pnpm install --frozen-lockfile
fi

compose=(docker compose --env-file /dev/null -p dstag-dev -f "$PWD/docker-compose.yml" -f "$PWD/deploy/dev.yml")
export POSTGRES_PASSWORD=dstag_local_dev
"${compose[@]}" up -d --wait --wait-timeout 60 postgres
address=$("${compose[@]}" port postgres 5432)
export DATABASE_URL="postgres://dstag:$POSTGRES_PASSWORD@$address/dstag?sslmode=disable"
export DS_HOST=127.0.0.1 DS_PORT=3000 DS_LOCAL_HTTP=1
binary=$(cd server && moon run cmd/server --build-only --target native | node -p 'JSON.parse(require("fs").readFileSync(0,"utf8")).artifacts_path[0]')
(
  cd server
  "$binary" init
  exists=$("${compose[@]}" exec -T postgres psql -U dstag -Atc "SELECT count(*) FROM \"user\" WHERE email='alice@example.test'")
  if [[ "$exists" == 0 ]]; then
    DS_EMAIL=alice@example.test DS_NAME=Alice DS_PASSWORD=dstag-local-dev "$binary" add-user
  fi
)
(cd server && exec "$binary") &
api=$!
trap 'kill "$api" 2>/dev/null || true; wait "$api" 2>/dev/null || true' EXIT
for ((attempt=0; attempt<100; attempt++)); do
  kill -0 "$api"
  if curl -fsS http://127.0.0.1:3000/ready >/dev/null 2>&1; then break; fi
  sleep 0.1
done
curl -fsS http://127.0.0.1:3000/ready >/dev/null
printf '\nLocal development account: alice@example.test / dstag-local-dev\n\n'
pnpm --dir web dev --host 127.0.0.1 --port 5173 --strictPort
