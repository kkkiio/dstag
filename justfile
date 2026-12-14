default:
    just --list

check:
    cd server && sh prepare-pi.sh && moon check --deny-warn && moon fmt --check
    pnpm --dir web typecheck
    pnpm --dir e2e typecheck

fmt:
    cd server && sh prepare-pi.sh && moon fmt && moon info
    pnpm exec prettier --write "web/**/*.{ts,tsx,json,css,html,md}" "e2e/**/*.{ts,mjs,json}" AGENTS.md README.md

test: native-test e2e

native-test:
    cd server && sh prepare-pi.sh && moon test --no-parallelize --target native -p '^KKKIIO/dstag/'

e2e: build
    pnpm --dir e2e bdd

build:
    cd server && sh prepare-pi.sh && moon build cmd/server --target native
    pnpm --dir web build

dev:
    sh server/prepare-pi.sh
    bash deploy/dev.sh

live *args: build
    cd e2e && node --env-file-if-exists=../.env node_modules/@cucumber/cucumber/bin/cucumber.js --profile live {{args}}

container-test:
    docker compose --env-file /dev/null build server web
    node deploy/test-containers.mjs
