default:
    just --list

check:
    cd server && moon check --deny-warn && moon fmt --check
    pnpm --dir web typecheck

fmt:
    cd server && moon fmt && moon info
    pnpm exec prettier --write "web/**/*.{ts,tsx,json,css,html,md}" AGENTS.md README.md

test:
    cd server && moon test --target native
    pnpm exec vitest run web/

build:
    cd server && moon build --target native
    pnpm --dir web build

dev:
    pnpm dev
