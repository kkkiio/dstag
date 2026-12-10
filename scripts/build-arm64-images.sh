#!/usr/bin/env bash
set -euo pipefail

REGISTRY="${REGISTRY:?set REGISTRY, e.g. ghcr.io/<user>}"
TAG="${TAG:-$(git rev-parse --short HEAD 2>/dev/null || echo dev)}"
PLATFORMS="${PLATFORMS:-linux/arm64}"

cd "$(dirname "$0")/.."

for target in server web; do
  echo "==> building $REGISTRY/ds-tag/$target:$TAG ($PLATFORMS)"
  docker buildx build \
    --platform "$PLATFORMS" \
    -f "apps/$target/Dockerfile" \
    -t "$REGISTRY/ds-tag/$target:$TAG" \
    --push \
    .
done

echo "==> digests"
for target in server web; do
  docker buildx imagetools inspect "$REGISTRY/ds-tag/$target:$TAG" \
    | grep -E '^(Name|Digest|Platform)' || true
done
