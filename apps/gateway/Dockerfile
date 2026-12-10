# syntax=docker/dockerfile:1
#
# Placeholder: @dstag/gateway has no runnable entrypoint yet
# (apps/gateway contains only package.json). Re-enable builds of this
# target once src/ and a build script exist. The Helm chart deploys only
# server + dschat; gateway stays disabled in values.yaml.

FROM docker.io/library/node:24-alpine
RUN echo "gateway image is a placeholder: no runnable source in apps/gateway" >&2 && exit 1
