#!/bin/sh
set -eu
set +x
. "$TOOL_SERVICE_DEPLOYMENT_SHELL/public-verification.sh"
. "$TOOL_SERVICE_DEPLOYMENT_SHELL/operation.sh"

descriptor=${1:-}
[ "$descriptor" = environments/dev.json ] && [ "$#" -eq 1 ] \
    || { echo 'Usage: tool-service-deployment deploy environments/dev.json' >&2; exit 1; }
branch=$(git symbolic-ref --quiet --short HEAD) || { echo 'Dev deployment requires a non-detached task/* branch' >&2; exit 1; }
case "$branch" in task/*) ;; *) echo 'Dev deployment requires a non-detached task/* branch' >&2; exit 1;; esac
[ -z "$(git status --porcelain --untracked-files=normal)" ] || { echo 'Refusing to deploy a dirty worktree' >&2; exit 1; }
[ -f "$descriptor" ] && [ ! -L "$descriptor" ] \
    || { echo 'Canonical Dev environment descriptor must be a regular file' >&2; exit 1; }
git ls-files --error-unmatch -- "$descriptor" >/dev/null 2>&1 \
    || { echo 'Canonical Dev environment descriptor must be tracked' >&2; exit 1; }
git diff --quiet HEAD -- "$descriptor" || { echo 'Canonical Dev environment descriptor must be unmodified' >&2; exit 1; }
node "$TOOL_SERVICE_DEPLOYMENT_CLI" validate-environment "$descriptor" --deployed
environment=$(node -p "JSON.parse(require('fs').readFileSync(process.argv[1])).environment" "$descriptor")
[ "$environment" = dev ] || { echo 'This command deploys only to dev' >&2; exit 1; }
host=$(node -p "JSON.parse(require('fs').readFileSync(process.argv[1])).deployHost" "$descriptor")
root=$(node -p "JSON.parse(require('fs').readFileSync(process.argv[1])).remoteRoot" "$descriptor")
pod=$(node -p "JSON.parse(require('fs').readFileSync(process.argv[1])).podName" "$descriptor")
origin=$(node -p "JSON.parse(require('fs').readFileSync(process.argv[1])).serviceOrigin" "$descriptor")
api=$(node -p "JSON.parse(require('fs').readFileSync(process.argv[1])).erikApiUrl" "$descriptor")
target=$(node -p "JSON.parse(require('fs').readFileSync(process.argv[1])).targetIdentifier" "$descriptor")
service_id=$(node -p "JSON.parse(require('fs').readFileSync(process.argv[1])).serviceId" "$descriptor")
expected_revision=$(node -p "JSON.parse(require('fs').readFileSync(process.argv[1])).expectedManifestRevision" "$descriptor")
commit=$(git rev-parse HEAD)
lock_owner=$(new_lock_owner "deploy-$commit") || exit 1

# Build and bind all local identity before the first network command.
pnpm verify
local_manifest=$(cat dist/tool-service-manifest.json)
local_digest=$(node "$TOOL_SERVICE_DEPLOYMENT_CLI" manifest-digest)
[ "$(node "$TOOL_SERVICE_DEPLOYMENT_CLI" manifest-service-id)" = "$service_id" ] \
    || { echo 'Dev descriptor serviceId does not match the built manifest' >&2; exit 1; }
artifact=$(node "$TOOL_SERVICE_DEPLOYMENT_CLI" artifact)
checksum="$artifact.sha256"
remote_artifact="/tmp/tool-service-$commit.tgz"
remote_checksum="$remote_artifact.sha256"

ssh "$host" sudo sh -s -- "$root" "$target" "$pod" "$api" "$origin" <<'REMOTE'
set -eu
root=$1; target=$2; pod=$3; api=$4; origin=$5
marker="${root%/src}/target-id"
[ -f "$marker" ] && [ "$(cat "$marker")" = "$target" ] || { echo 'Remote target identity does not match descriptor' >&2; exit 1; }
sudo podman exec "$pod" env -u ERIK_ENVIRONMENT -u ERIK_API_URL -u PUBLIC_URL -u HOST \
    -u ERIK_TOOL_SERVICE_REGISTRATION_SECRET node --env-file=/run/tool-service/runtime.env -e '
    const [api, origin] = process.argv.slice(1);
    if (process.env.ERIK_ENVIRONMENT !== "dev" || process.env.ERIK_API_URL !== api
        || process.env.PUBLIC_URL !== origin || process.env.HOST !== "0.0.0.0"
        || !Object.hasOwn(process.env, "ERIK_TOOL_SERVICE_REGISTRATION_SECRET")
        || process.getuid?.() !== 1000) process.exit(1);
' -- "$api" "$origin" || { echo 'Live pod environment identity, service UID, or registration-secret setting is invalid' >&2; exit 1; }
REMOTE

lock_cleanup_intent=1
install_lock_cleanup_traps
ssh "$host" sudo sh -s -- "$root" "$target" "$lock_owner" < "$TOOL_SERVICE_DEPLOYMENT_SHELL/acquire-lock.sh"
record_rollback_target() {
    ssh "$host" sudo sh -s -- "$root" "$target" "$lock_owner" <<'REMOTE'
set -eu
root=$1; target=$2; owner=$3; lock="$root/.deploy-lock"; marker="${root%/src}/target-id"
[ -f "$marker" ] && [ "$(cat "$marker")" = "$target" ] || exit 1
[ -f "$lock/owner" ] && [ "$(cat "$lock/owner")" = "$owner" ] || { echo 'Deployment lock ownership was lost' >&2; exit 1; }
[ -d "$root" ] && [ ! -L "$root" ] && [ -d "$root/releases" ] && [ ! -L "$root/releases" ] \
    || { echo 'Remote release paths must be real directories while recording rollback target' >&2; exit 1; }
[ ! -L "$root/rollback-target" ] && [ ! -L "$root/rollback-target.next" ] \
    || { echo 'Rollback target paths must not be symlinks' >&2; exit 1; }
previous=$(cat "$lock/previous"); current=$(readlink "$root/current")
[ "$previous" != "$current" ] || exit 0
if [ -n "$previous" ]; then
    commit=${previous#releases/}
    [ "$previous" = "releases/$commit" ] && [ "${#commit}" -eq 40 ] || { echo 'Invalid previous release identity' >&2; exit 1; }
    case "$commit" in *[!0-9a-f]*) echo 'Invalid previous release identity' >&2; exit 1;; esac
    printf '%s\n' "$commit" > "$root/rollback-target.next"
    mv -Tf "$root/rollback-target.next" "$root/rollback-target"
else
    rm -f "$root/rollback-target"
fi
REMOTE
}

scp -q "$artifact" "$checksum" "$host:/tmp/"
if ! ssh "$host" sudo sh -s -- "$root" "$pod" "$target" "$commit" "$lock_owner" "$remote_artifact" "$remote_checksum" "$api" "$origin" <<'REMOTE'
set -eu
root=$1; pod=$2; target=$3; commit=$4; owner=$5; artifact=$6; checksum=$7; api=$8; origin=$9
lock="$root/.deploy-lock"; marker="${root%/src}/target-id"
[ -f "$marker" ] && [ "$(cat "$marker")" = "$target" ] || { echo 'Remote target identity does not match descriptor' >&2; exit 1; }
[ -f "$lock/owner" ] && [ "$(cat "$lock/owner")" = "$owner" ] || { echo 'Deployment lock ownership was lost' >&2; exit 1; }
[ -d "$root" ] && [ ! -L "$root" ] && [ -d "$root/releases" ] && [ ! -L "$root/releases" ] \
    || { echo 'Remote release paths must be real directories' >&2; exit 1; }
cleanup_upload() { rm -f "$artifact" "$checksum"; }
trap cleanup_upload EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM
check_live_environment() {
    sudo podman exec "$pod" env -u ERIK_ENVIRONMENT -u ERIK_API_URL -u PUBLIC_URL -u HOST \
        -u ERIK_TOOL_SERVICE_REGISTRATION_SECRET node --env-file=/run/tool-service/runtime.env -e '
        const [api, origin] = process.argv.slice(1);
        if (process.env.ERIK_ENVIRONMENT !== "dev" || process.env.ERIK_API_URL !== api
            || process.env.PUBLIC_URL !== origin || process.env.HOST !== "0.0.0.0"
            || !Object.hasOwn(process.env, "ERIK_TOOL_SERVICE_REGISTRATION_SECRET")
            || process.getuid?.() !== 1000) process.exit(1);
    ' -- "$api" "$origin"
}
release_integrity() {
    checked_release=$1; checked_commit=$2
    [ -d "$root" ] && [ ! -L "$root" ] && [ -d "$root/releases" ] && [ ! -L "$root/releases" ] \
        && [ -d "$checked_release" ] && [ ! -L "$checked_release" ] && [ -f "$checked_release/.artifact.tgz" ] \
        && [ -f "$checked_release/.artifact.sha256" ] && [ -f "$checked_release/.ready" ] \
        && [ -f "$checked_release/release-content.sha256" ] \
        && [ -f "$checked_release/dist/build-commit" ] \
        && [ "$(tr -d '\n' < "$checked_release/dist/build-commit")" = "$checked_commit" ] \
        && [ -f "$checked_release/dist/tool-service-manifest.json" ] \
        && [ -f "$checked_release/dist/deployment-evidence.json" ] || return 1
    installed_digest=$(sha256sum "$checked_release/.artifact.tgz" | cut -d ' ' -f 1)
    [ "$installed_digest" = "$(cat "$checked_release/.artifact.sha256")" ] || return 1
    (cd "$checked_release" && sha256sum -c release-content.sha256 >/dev/null) || return 1
    [ -z "$(find "$checked_release" ! -user root -print -quit)" ] || return 1
    [ -z "$(find "$checked_release" ! -type l -perm /222 -print -quit)" ] || return 1
    canonical_release=$(cd "$checked_release" && pwd -P) || return 1
    find "$checked_release" -type l -exec sh -c '
        root=$1; shift
        for link do
            target=$(readlink -f "$link") || exit 1
            [ -e "$target" ] || exit 1
            case "$target" in "$root"|"$root"/*) ;; *) exit 1;; esac
        done
    ' sh "$canonical_release" {} + || return 1
}
check_live_environment || { echo 'Live pod environment identity changed before deployment switch' >&2; exit 1; }
(cd /tmp && sha256sum -c "$(basename "$checksum")") >/dev/null
incoming_digest=$(sha256sum "$artifact" | cut -d ' ' -f 1)
releases="$root/releases"; release="$releases/$commit"; release_link="releases/$commit"; created=0; rejected=''
[ ! -L "$release" ] || { echo 'Commit release path must not be a symlink' >&2; exit 1; }
if [ -e "$release" ]; then
    if release_integrity "$release" "$commit"; then
        [ "$(cat "$release/.artifact.sha256")" = "$incoming_digest" ] \
            || { echo 'Existing immutable commit release has a different artifact digest' >&2; exit 1; }
    else
        current=''; [ ! -L "$root/current" ] || current=$(readlink "$root/current")
        [ "$current" != "$release_link" ] \
            || { echo 'Selected existing commit release has no trustworthy read-only integrity evidence' >&2; exit 1; }
        rejected="$releases/.rejected-$commit-$owner"
        [ ! -e "$rejected" ] || { echo 'A rejected release quarantine already exists for this operation' >&2; exit 1; }
        mv "$release" "$rejected"
    fi
fi
if [ ! -e "$release" ]; then
    staging=$(mktemp -d "$releases/.$commit.XXXXXX")
    cleanup_upload() { if [ -n "${staging:-}" ]; then rm -rf "$staging"; fi; rm -f "$artifact" "$checksum"; }
    tar -xzf "$artifact" -C "$staging"
    (cd "$staging" && sha256sum -c release-content.sha256 >/dev/null) \
        || { echo 'Extracted release content does not match the retained artifact' >&2; exit 1; }
    cp "$artifact" "$staging/.artifact.tgz"
    printf '%s\n' "$incoming_digest" > "$staging/.artifact.sha256"
    [ "$(tr -d '\n' < "$staging/dist/build-commit")" = "$commit" ] || { echo 'Artifact build provenance does not match its commit' >&2; exit 1; }
    mv "$staging" "$release"
    staging=''; created=1
fi
if [ -d "$root/current" ] && [ ! -L "$root/current" ]; then
    rmdir "$root/current" || { echo 'Refusing to replace a non-empty current release directory' >&2; exit 1; }
fi
old=''; [ ! -L "$root/current" ] || old=$(readlink "$root/current")
if [ -n "$old" ]; then
    old_commit=${old#releases/}
    [ "$old" = "releases/$old_commit" ] && [ "${#old_commit}" -eq 40 ] \
        || { echo 'Current release identity is invalid' >&2; exit 1; }
    release_integrity "$root/$old" "$old_commit" \
        || { echo 'Current release lacks trustworthy read-only integrity evidence; refusing an unrestorable switch' >&2; exit 1; }
fi
printf '%s\n' "$old" > "$lock/previous"
printf '%s\n' "$created" > "$lock/created"
touch "$lock/switch-intent"
ln -sfn "$release_link" "$root/current.next"
mv -Tf "$root/current.next" "$root/current"
if [ "$created" -eq 1 ]; then
    sudo podman exec --user 0 "$pod" sh /app/current/tool-service-deployment/post-deploy.sh
    (cd "$release" && sha256sum -c release-content.sha256 >/dev/null) \
        || { echo 'Release content changed during production installation' >&2; exit 1; }
    chown -hR root:root "$release"
    find "$release" -type d -exec chmod 0555 {} +
    find "$release" -type f -exec chmod a-w {} +
    release_integrity "$release" "$commit" || { echo 'Completed release failed read-only integrity verification' >&2; exit 1; }
    [ -z "$rejected" ] || rm -rf "$rejected"
fi
check_live_environment || { echo 'Live pod environment identity changed before restart' >&2; exit 1; }
sudo podman restart "$pod" >/dev/null
REMOTE
then
    echo 'Remote deployment phase failed; restoring the previous release if current was switched' >&2
    restore_previous_release deployment 1 "$commit" 1 || true
    exit 1
fi

attempt=0
while [ "$attempt" -lt 20 ]; do
    if verify_public "$origin" "$commit" "$expected_revision" "$local_digest" "$local_manifest"; then
        if ! record_rollback_target; then
            echo 'Could not record the deployment rollback target; restoring the previous release' >&2
            restore_previous_release deployment 1 "$commit" || true
            exit 1
        fi
        echo "Deployed commit $commit to dev"
        exit 0
    fi
    attempt=$((attempt + 1)); sleep 3
done

echo 'Deployment verification failed; restoring the previous release' >&2
restore_previous_release deployment 1 "$commit" || true
exit 1
