#!/bin/sh
set -eu
set +x
. "$TOOL_SERVICE_DEPLOYMENT_SHELL/public-verification.sh"
. "$TOOL_SERVICE_DEPLOYMENT_SHELL/operation.sh"

descriptor=${1:-}
[ "$#" -eq 0 ] || shift
if [ "${1:-}" = -- ]; then shift; fi
[ "$descriptor" = environments/dev.json ] && [ "$#" -eq 1 ] \
    || { echo 'Usage: tool-service-deployment rollback environments/dev.json [--] <full-commit-sha>' >&2; exit 1; }
commit=$1
case "$commit" in *[!0-9a-f]*|'') echo 'Rollback requires a full lowercase Git SHA' >&2; exit 1;; esac
[ "${#commit}" -eq 40 ] || { echo 'Rollback requires a full Git SHA' >&2; exit 1; }
branch=$(git symbolic-ref --quiet --short HEAD) || { echo 'Dev rollback requires a non-detached task/* branch' >&2; exit 1; }
case "$branch" in task/*) ;; *) echo 'Dev rollback requires a non-detached task/* branch' >&2; exit 1;; esac
[ -z "$(git status --porcelain --untracked-files=normal)" ] || { echo 'Refusing to roll back from a dirty worktree' >&2; exit 1; }
[ -f "$descriptor" ] && [ ! -L "$descriptor" ] \
    || { echo 'Canonical Dev environment descriptor must be a regular file' >&2; exit 1; }
git ls-files --error-unmatch -- "$descriptor" >/dev/null 2>&1 \
    || { echo 'Canonical Dev environment descriptor must be tracked' >&2; exit 1; }
git diff --quiet HEAD -- "$descriptor" || { echo 'Canonical Dev environment descriptor must be unmodified' >&2; exit 1; }
node "$TOOL_SERVICE_DEPLOYMENT_CLI" validate-environment "$descriptor" --deployed
environment=$(node -p "JSON.parse(require('fs').readFileSync(process.argv[1])).environment" "$descriptor")
[ "$environment" = dev ] || { echo 'This command rolls back only dev' >&2; exit 1; }
host=$(node -p "JSON.parse(require('fs').readFileSync(process.argv[1])).deployHost" "$descriptor")
root=$(node -p "JSON.parse(require('fs').readFileSync(process.argv[1])).remoteRoot" "$descriptor")
pod=$(node -p "JSON.parse(require('fs').readFileSync(process.argv[1])).podName" "$descriptor")
origin=$(node -p "JSON.parse(require('fs').readFileSync(process.argv[1])).serviceOrigin" "$descriptor")
api=$(node -p "JSON.parse(require('fs').readFileSync(process.argv[1])).erikApiUrl" "$descriptor")
target=$(node -p "JSON.parse(require('fs').readFileSync(process.argv[1])).targetIdentifier" "$descriptor")
service_id=$(node -p "JSON.parse(require('fs').readFileSync(process.argv[1])).serviceId" "$descriptor")
expected_revision=$(node -p "JSON.parse(require('fs').readFileSync(process.argv[1])).expectedManifestRevision" "$descriptor")
lock_owner=$(new_lock_owner "rollback-$commit") || exit 1

ssh "$host" sudo sh -s -- "$root" "$target" "$pod" "$commit" "$api" "$origin" <<'REMOTE'
set -eu
root=$1; target=$2; pod=$3; commit=$4; api=$5; origin=$6; marker="${root%/src}/target-id"
[ -f "$marker" ] && [ "$(cat "$marker")" = "$target" ] || { echo 'Remote target identity does not match descriptor' >&2; exit 1; }
sudo podman exec "$pod" env -u ERIK_ENVIRONMENT -u ERIK_API_URL -u PUBLIC_URL -u HOST \
    -u ERIK_TOOL_SERVICE_REGISTRATION_SECRET node --env-file=/run/tool-service/runtime.env -e '
    const [api, origin] = process.argv.slice(1);
    if (process.env.ERIK_ENVIRONMENT !== "dev" || process.env.ERIK_API_URL !== api
        || process.env.PUBLIC_URL !== origin || process.env.HOST !== "0.0.0.0"
        || !Object.hasOwn(process.env, "ERIK_TOOL_SERVICE_REGISTRATION_SECRET")
        || process.getuid?.() !== 1000) process.exit(1);
' -- "$api" "$origin" || { echo 'Live pod environment identity, service UID, or registration-secret setting is invalid' >&2; exit 1; }
release="$root/releases/$commit"
[ -d "$root" ] && [ ! -L "$root" ] && [ -d "$root/releases" ] && [ ! -L "$root/releases" ] \
    && [ -d "$release" ] && [ ! -L "$release" ] && [ -f "$release/.artifact.tgz" ] && [ -f "$release/.artifact.sha256" ] && [ -f "$release/.ready" ] \
    && [ -f "$release/release-content.sha256" ] \
    && [ -f "$release/dist/build-commit" ] && [ "$(tr -d '\n' < "$release/dist/build-commit")" = "$commit" ] \
    && [ -f "$release/dist/tool-service-manifest.json" ] && [ -f "$release/dist/deployment-evidence.json" ] \
    || { echo 'Requested commit is not a complete installed release' >&2; exit 1; }
[ "$(sha256sum "$release/.artifact.tgz" | cut -d ' ' -f 1)" = "$(cat "$release/.artifact.sha256")" ] \
    || { echo 'Requested commit release failed its artifact digest check' >&2; exit 1; }
(cd "$release" && sha256sum -c release-content.sha256 >/dev/null) \
    || { echo 'Requested commit release content does not match its retained artifact' >&2; exit 1; }
[ -z "$(find "$release" ! -user root -print -quit)" ] && [ -z "$(find "$release" ! -type l -perm /222 -print -quit)" ] \
    || { echo 'Requested commit release is not root-owned and read-only' >&2; exit 1; }
canonical_release=$(cd "$release" && pwd -P)
find "$release" -type l -exec sh -c '
    root=$1; shift
    for link do
        target=$(readlink -f "$link") || exit 1
        [ -e "$target" ] || exit 1
        case "$target" in "$root"|"$root"/*) ;; *) exit 1;; esac
    done
' sh "$canonical_release" {} + || { echo 'Requested commit release has an external or dangling symlink' >&2; exit 1; }
REMOTE

lock_cleanup_intent=1
install_lock_cleanup_traps
ssh "$host" sudo sh -s -- "$root" "$target" "$lock_owner" < "$TOOL_SERVICE_DEPLOYMENT_SHELL/acquire-lock.sh"
record_rollback_target() {
    ssh "$host" sudo sh -s -- "$root" "$target" "$lock_owner" <<'REMOTE'
set -eu
root=$1; target=$2; owner=$3; lock="$root/.deploy-lock"; marker="${root%/src}/target-id"
[ -f "$marker" ] && [ "$(cat "$marker")" = "$target" ] || exit 1
[ -f "$lock/owner" ] && [ "$(cat "$lock/owner")" = "$owner" ] || { echo 'Rollback lock ownership was lost' >&2; exit 1; }
[ -d "$root" ] && [ ! -L "$root" ] && [ -d "$root/releases" ] && [ ! -L "$root/releases" ] \
    || { echo 'Remote release paths must be real directories while recording rollback target' >&2; exit 1; }
[ ! -L "$root/rollback-target" ] && [ ! -L "$root/rollback-target.next" ] \
    || { echo 'Rollback target paths must not be symlinks' >&2; exit 1; }
previous=$(cat "$lock/previous"); commit=${previous#releases/}
[ "$previous" = "releases/$commit" ] && [ "${#commit}" -eq 40 ] || { echo 'Invalid previous release identity' >&2; exit 1; }
case "$commit" in *[!0-9a-f]*) echo 'Invalid previous release identity' >&2; exit 1;; esac
printf '%s\n' "$commit" > "$root/rollback-target.next"
mv -Tf "$root/rollback-target.next" "$root/rollback-target"
REMOTE
}
expected_manifest=$(ssh "$host" sudo cat "$root/releases/$commit/dist/tool-service-manifest.json") \
    || { echo 'Requested commit has no retained manifest' >&2; exit 1; }
expected_evidence=$(ssh "$host" sudo cat "$root/releases/$commit/dist/deployment-evidence.json") \
    || { echo 'Requested commit has no retained deployment evidence' >&2; exit 1; }
expected_digest=$(printf '%s' "$expected_manifest" | node "$TOOL_SERVICE_DEPLOYMENT_CLI" manifest-digest -)
[ "$(printf '%s' "$expected_manifest" | node "$TOOL_SERVICE_DEPLOYMENT_CLI" manifest-service-id -)" = "$service_id" ] \
    || { echo 'Rollback manifest serviceId does not match the canonical Dev descriptor' >&2; exit 1; }
printf '%s' "$expected_evidence" | node -e '
const evidence = JSON.parse(require("fs").readFileSync(0, "utf8"));
const [serviceId, api, origin, target, revision] = process.argv.slice(1);
if (evidence.environment !== "dev" || evidence.serviceId !== serviceId || evidence.erikApiUrl !== api
    || evidence.serviceOrigin !== origin || evidence.targetIdentifier !== target
    || evidence.expectedManifestRevision !== Number(revision)) process.exit(1);
' "$service_id" "$api" "$origin" "$target" "$expected_revision" \
    || { echo 'Rollback release evidence does not match the canonical Dev descriptor' >&2; exit 1; }

if ! ssh "$host" sudo sh -s -- "$root" "$pod" "$target" "$commit" "$lock_owner" "$api" "$origin" <<'REMOTE'
set -eu
root=$1; pod=$2; target=$3; commit=$4; owner=$5; api=$6; origin=$7; lock="$root/.deploy-lock"; marker="${root%/src}/target-id"
[ -f "$marker" ] && [ "$(cat "$marker")" = "$target" ] || exit 1
[ -f "$lock/owner" ] && [ "$(cat "$lock/owner")" = "$owner" ] || { echo 'Deployment lock ownership was lost' >&2; exit 1; }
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
    [ "$(sha256sum "$checked_release/.artifact.tgz" | cut -d ' ' -f 1)" = "$(cat "$checked_release/.artifact.sha256")" ] || return 1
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
sudo podman exec "$pod" env -u ERIK_ENVIRONMENT -u ERIK_API_URL -u PUBLIC_URL -u HOST \
    -u ERIK_TOOL_SERVICE_REGISTRATION_SECRET node --env-file=/run/tool-service/runtime.env -e '
    const [api, origin] = process.argv.slice(1);
    if (process.env.ERIK_ENVIRONMENT !== "dev" || process.env.ERIK_API_URL !== api
        || process.env.PUBLIC_URL !== origin || process.env.HOST !== "0.0.0.0"
        || !Object.hasOwn(process.env, "ERIK_TOOL_SERVICE_REGISTRATION_SECRET")
        || process.getuid?.() !== 1000) process.exit(1);
' -- "$api" "$origin" || { echo 'Live pod environment identity changed before rollback switch' >&2; exit 1; }
release="$root/releases/$commit"
release_integrity "$release" "$commit" \
    || { echo 'Requested commit release lost read-only integrity before rollback switch' >&2; exit 1; }
release_link="releases/$commit"; old=''
[ ! -L "$root/current" ] || old=$(readlink "$root/current")
if [ -n "$old" ]; then
    old_commit=${old#releases/}
    [ "$old" = "releases/$old_commit" ] && [ "${#old_commit}" -eq 40 ] \
        || { echo 'Current release identity is invalid' >&2; exit 1; }
    old_release="$root/$old"
    release_integrity "$old_release" "$old_commit" \
        || { echo 'Current release lacks trustworthy read-only integrity evidence; refusing an unrestorable rollback' >&2; exit 1; }
fi
printf '%s\n' "$old" > "$lock/previous"
touch "$lock/switch-intent"
ln -sfn "$release_link" "$root/current.next"
mv -Tf "$root/current.next" "$root/current"
sudo podman restart "$pod" >/dev/null
REMOTE
then
    echo 'Remote rollback phase failed; restoring the preceding release if current was switched' >&2
    restore_previous_release rollback 0 "$commit" 1 || true
    exit 1
fi

attempt=0
while [ "$attempt" -lt 20 ]; do
    if verify_public "$origin" "$commit" "$expected_revision" "$expected_digest" "$expected_manifest"; then
        if ! record_rollback_target; then
            echo 'Could not record the rollback target; restoring the preceding release' >&2
            restore_previous_release rollback 0 "$commit" || true
            exit 1
        fi
        echo "Rolled dev back to $commit"
        exit 0
    fi
    attempt=$((attempt + 1)); sleep 3
done

echo 'Rollback verification failed; restoring the release that preceded it' >&2
restore_previous_release rollback 0 "$commit" || true
exit 1
