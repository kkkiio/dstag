# syntax=docker/dockerfile:1

ARG NODE_IMAGE=docker.io/library/node:24-bookworm-slim

FROM ${NODE_IMAGE} AS base
ENV PNPM_HOME=/pnpm
ENV PATH="${PNPM_HOME}:${PATH}"
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable
WORKDIR /repo

FROM base AS deps
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY --parents apps/*/package.json packages/*/package.json ./
RUN --mount=type=cache,id=pnpm,target=/pnpm/store \
    pnpm install --frozen-lockfile

FROM deps AS build
COPY . .
RUN pnpm -r --filter "@ds-tag/server..." --if-present build
RUN --mount=type=cache,id=pnpm,target=/pnpm/store \
    pnpm --filter @ds-tag/server deploy --prod --legacy /prod/server \
    && rm -rf /prod/server/src /prod/server/test /prod/server/tsconfig.json /prod/server/Dockerfile

FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production
WORKDIR /app
ARG DEVIN_CLI_VERSION=3000.16.16
ARG DEVIN_CLI_SHA256=bfec88bd4d63fc91531b56f18567d07bf6553e57685b24ee26a48457e0040939
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl \
    && rm -rf /var/lib/apt/lists/* \
    && if [ "$(dpkg --print-architecture)" = "arm64" ]; then \
      curl -fsSL "https://static.devin.ai/cli/${DEVIN_CLI_VERSION}/devin-${DEVIN_CLI_VERSION}-aarch64-unknown-linux.tar.gz" -o /tmp/devin.tgz \
      && echo "${DEVIN_CLI_SHA256}  /tmp/devin.tgz" | sha256sum -c - \
      && mkdir -p /tmp/devin-cli && tar -xzf /tmp/devin.tgz -C /tmp/devin-cli \
      && cp "$(find /tmp/devin-cli -type f -name devin | head -1)" /usr/local/bin/devin \
      && chmod 0755 /usr/local/bin/devin \
      && rm -rf /tmp/devin.tgz /tmp/devin-cli; \
    fi \
    && mkdir -p /app/migrations /var/lib/ds-tag/journals /var/lib/ds-tag/pglite /home/node/.local/share/devin /home/node/.config/devin \
    && chown -R node:node /app /var/lib/ds-tag /home/node/.local/share/devin /home/node/.config/devin
COPY --from=build --chown=node:node /prod/server/ ./
COPY --from=build --chown=node:node /repo/packages/control-plane/migrations/ /app/node_modules/@ds-tag/control-plane/migrations/
COPY --from=build --chown=node:node /repo/packages/control-plane/migrations/schema.sql /app/migrations/schema.sql
USER node
EXPOSE 3000
ENV PORT=3000 \
    ROUTER_JOURNAL_DIR=/var/lib/ds-tag/journals \
    DS_TAG_PGLITE_DIR=/var/lib/ds-tag/pglite
VOLUME ["/var/lib/ds-tag/journals"]
CMD ["node", "dist/index.js"]
