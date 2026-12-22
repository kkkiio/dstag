FROM node:24-bookworm-slim AS base
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl openssh-client && rm -rf /var/lib/apt/lists/*

FROM base AS native
RUN apt-get update && apt-get install -y --no-install-recommends build-essential git libssl-dev && rm -rf /var/lib/apt/lists/*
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

FROM base
ENV DS_HOST=0.0.0.0 DS_PORT=3000
WORKDIR /app/server
COPY --from=sandbox /app/node_modules /app/node_modules
COPY --from=native /dstag /usr/local/bin/dstag
COPY server/router_agent/sandbox.mjs router_agent/
COPY migrations/dstag /app/migrations/dstag
COPY migrations/dschat /app/migrations/dschat
RUN mkdir -p /home/node/files && chown node:node /home/node/files
USER node
EXPOSE 3000
ENTRYPOINT ["dstag"]
