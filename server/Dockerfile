FROM node:24-bookworm-slim AS base
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl && rm -rf /var/lib/apt/lists/*

FROM base AS pi
WORKDIR /opt/server-agent
COPY server/workers/server_agent/package*.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund
COPY server/workers/server_agent/*.mjs ./

FROM base AS native
RUN apt-get update && apt-get install -y --no-install-recommends build-essential libssl-dev git && rm -rf /var/lib/apt/lists/*
COPY .moon-version /tmp/moon-version
ENV PATH="/root/.moon/bin:${PATH}"
RUN curl -fsSL --retry 3 https://cli.moonbitlang.com/install/unix.sh -o /tmp/install.sh && bash /tmp/install.sh "$(cat /tmp/moon-version)" && moon version --all
WORKDIR /src/dstag/server
COPY server/moon.mod ./
RUN moon update && moon tree
COPY server/ ./
RUN moon build cmd/server --target native --release && cp _build/native/release/build/cmd/server/server.exe /dstag

FROM base AS sandbox
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --prod --frozen-lockfile --ignore-scripts

FROM base AS devin
ARG TARGETARCH
ARG DEVIN_VERSION=3000.16.16
RUN case "$TARGETARCH" in \
    arm64) arch=aarch64; checksum=bfec88bd4d63fc91531b56f18567d07bf6553e57685b24ee26a48457e0040939 ;; \
    amd64) arch=x86_64; checksum=1cb9f1395caa1b430154fd8c9420d1f174d5b6a4fa211f472a4bfe957bc84c45 ;; \
    *) exit 1 ;; esac && \
    curl --retry 3 -fsSL "https://static.devin.ai/cli/${DEVIN_VERSION}/devin-${DEVIN_VERSION}-${arch}-unknown-linux.tar.gz" -o /tmp/devin.tgz && \
    echo "$checksum  /tmp/devin.tgz" | sha256sum -c - && mkdir /opt/devin && tar -xzf /tmp/devin.tgz -C /opt/devin && chmod 755 /opt/devin/bin/devin

FROM base
ENV DS_HOST=0.0.0.0 DS_PORT=3000 PATH="/opt/devin/bin:${PATH}"
WORKDIR /app/server
COPY --from=pi /opt/server-agent /opt/server-agent
COPY --from=devin /opt/devin /opt/devin
COPY --from=sandbox /app/node_modules /app/node_modules
COPY --from=native /dstag /usr/local/bin/dstag
COPY server/router_agent/sandbox.mjs router_agent/
COPY migrations/dstag/schema.sql /app/migrations/dstag/
COPY migrations/dschat/schema.sql /app/migrations/dschat/
USER node
EXPOSE 3000
ENTRYPOINT ["dstag"]
