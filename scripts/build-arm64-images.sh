#!/usr/bin/env bash
set -euo pipefail

REGISTRY="${REGISTRY:?set REGISTRY, e.g. ghcr.io/<user>}"
TAG="${TAG:-$(git rev-parse --short HEAD 2>/dev/null || echo dev)}"
PLATFORMS="${PLATFORMS:-linux/arm64}"

cd "$(dirname "$0")/.."

for target in server dschat; do
  echo "==> building $REGISTRY/dstag/$target:$TAG ($PLATFORMS)"
  docker buildx build \
    --platform "$PLATFORMS" \
    -f "apps/$target/Dockerfile" \
    -t "$REGISTRY/dstag/$target:$TAG" \
    --push \
    .
done

echo "==> digests"
for target in server dschat; do
  docker buildx imagetools inspect "$REGISTRY/dstag/$target:$TAG" \
    | grep -E '^(Name|Digest|Platform)' || true
done
