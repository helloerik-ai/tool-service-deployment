#!/bin/sh
set -eu

[ -z "$(git status --porcelain --untracked-files=normal)" ] || { echo 'Refusing to create a commit artifact from a dirty worktree' >&2; exit 1; }
commit=$(git rev-parse HEAD)
case "$commit" in *[!0-9a-f]*|'') echo 'Artifact commit must be a full lowercase Git SHA' >&2; exit 1;; esac
[ "${#commit}" -eq 40 ] || { echo 'Artifact commit must be a full Git SHA' >&2; exit 1; }
[ -f dist/build-commit ] && [ "$(tr -d '\n' < dist/build-commit)" = "$commit" ] \
    || { echo 'Built provenance does not match the artifact commit' >&2; exit 1; }
[ -f dist/tool-service-manifest.json ] || { echo 'Built manifest is missing' >&2; exit 1; }
descriptor=environments/dev.json
[ -f "$descriptor" ] && [ ! -L "$descriptor" ] || { echo 'Canonical Dev environment descriptor must be a regular file' >&2; exit 1; }
git ls-files --error-unmatch -- "$descriptor" >/dev/null 2>&1 || { echo 'Canonical Dev environment descriptor must be tracked' >&2; exit 1; }
git diff --quiet HEAD -- "$descriptor" || { echo 'Canonical Dev environment descriptor must be unmodified' >&2; exit 1; }
node "$TOOL_SERVICE_DEPLOYMENT_CLI" validate-environment "$descriptor" >/dev/null
service_id=$(node -p "JSON.parse(require('fs').readFileSync(process.argv[1])).serviceId" "$descriptor")
[ "$(node "$TOOL_SERVICE_DEPLOYMENT_CLI" manifest-service-id)" = "$service_id" ] \
    || { echo 'Dev descriptor serviceId does not match the built manifest' >&2; exit 1; }

mkdir -p artifacts
archive="artifacts/tool-service-$commit.tgz"
staging=$(mktemp -d "${TMPDIR:-/tmp}/tool-service-artifact.XXXXXX")
trap 'rm -rf "$staging"' EXIT HUP INT TERM
mkdir -p "$staging/dist" "$staging/tool-service-deployment"
cp package.json pnpm-lock.yaml "$staging/"
cp "$TOOL_SERVICE_DEPLOYMENT_SHELL/post-deploy.sh" "$staging/tool-service-deployment/"
cp -R dist/src "$staging/dist/src"
cp dist/build-commit dist/tool-service-manifest.json "$staging/dist/"
node -e '
const fs = require("node:fs");
const value = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
const evidence = {
    environment: value.environment,
    serviceId: value.serviceId,
    erikApiUrl: value.erikApiUrl,
    serviceOrigin: value.serviceOrigin,
    targetIdentifier: value.targetIdentifier,
    expectedManifestRevision: value.expectedManifestRevision,
};
fs.writeFileSync(process.argv[2], JSON.stringify(evidence));
' "$descriptor" "$staging/dist/deployment-evidence.json"
find "$staging" -type f -exec touch -t 200001010000 {} +
(
    cd "$staging"
    find package.json pnpm-lock.yaml tool-service-deployment dist -type f ! -name release-content.sha256 -exec shasum -a 256 {} \; \
        | LC_ALL=C sort -k 2 > release-content.sha256
    touch -t 200001010000 release-content.sha256
)
(
    cd "$staging"
    find package.json pnpm-lock.yaml release-content.sha256 tool-service-deployment dist -type f -print \
        | LC_ALL=C sort \
        | tar --format=ustar --owner=0 --group=0 --numeric-owner -cf - -T -
) | gzip -n > "$archive"
(cd artifacts && shasum -a 256 "tool-service-$commit.tgz" > "tool-service-$commit.tgz.sha256")
printf '%s\n' "$archive"
