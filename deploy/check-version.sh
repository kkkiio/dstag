#!/usr/bin/env bash
set -euo pipefail
version=$(sed -n 's/^version = "\([^"]*\)"/\1/p' server/moon.mod)
test -n "$version"
test "$GITHUB_REF_NAME" = "v$version"
grep -Fx "appVersion: \"v$version\"" deploy/helm/dstag/Chart.yaml
grep -Fx -e "version: $version" -e "version: \"$version\"" deploy/helm/dstag/Chart.yaml
git merge-base --is-ancestor "$GITHUB_SHA" origin/main
test "$(git rev-parse "refs/tags/$GITHUB_REF_NAME^{commit}")" = "$GITHUB_SHA"
