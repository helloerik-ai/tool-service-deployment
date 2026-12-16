#!/bin/sh
set -eu

test -f dist/src/start.js
test -f dist/build-commit
test -f dist/tool-service-manifest.json
corepack pnpm install --frozen-lockfile --prod --ignore-scripts
touch .ready
