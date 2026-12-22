default:
    just --list

check: guard-no-whitebox
    cd server && moon check --deny-warn && moon fmt --check
    pnpm --dir web typecheck
    pnpm --dir e2e typecheck

fmt:
    cd server && moon fmt && moon info
    pnpm exec prettier --write "web/**/*.{ts,tsx,json,css,html,md}" "e2e/**/*.{ts,mjs,json}" AGENTS.md README.md

guard-no-whitebox:
    @files=$(find server web e2e -name '*_wbtest.mbt' -not -path 'server/_build/*' -not -path 'server/.mooncakes/*' -not -path 'server/.pi/*' -not -path '*/node_modules/*'); \
    if [ -n "$files" ]; then \
      echo "White-box test files are not allowed:" >&2; \
      echo "$files" >&2; \
      exit 1; \
    fi

test: guard-no-whitebox native-test e2e

native-test:
    cd server && moon test --no-parallelize --target native -p '^KKKIIO/dstag/'

e2e: build
    pnpm --dir e2e bdd

build:
    cd server && moon build cmd/server --target native
    pnpm --dir web build

dev:
    bash deploy/dev.sh

live *args: build
    cd e2e && node --env-file-if-exists=../.env node_modules/@cucumber/cucumber/bin/cucumber.js --profile live {{args}}

container-test:
    docker compose --env-file /dev/null build server web
    node deploy/test-containers.mjs
