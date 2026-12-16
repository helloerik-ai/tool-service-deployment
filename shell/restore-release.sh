#!/bin/sh
set -eu

root=$1
pod=$2
target=$3
owner=$4
failed_commit=$5
remove_created=$6
case "$failed_commit" in *[!0-9a-f]*|'') echo 'Failed release identity must be a full lowercase Git SHA' >&2; exit 1;; esac
[ "${#failed_commit}" -eq 40 ] || { echo 'Failed release identity must be a full Git SHA' >&2; exit 1; }
case "$remove_created" in 0|1) ;; *) echo 'Invalid failed release cleanup mode' >&2; exit 1;; esac
lock="$root/.deploy-lock"
marker="${root%/src}/target-id"
[ -f "$marker" ] && [ "$(cat "$marker")" = "$target" ] || { echo 'Remote target identity does not match descriptor during restoration' >&2; exit 1; }
[ -f "$lock/owner" ] && [ "$(cat "$lock/owner")" = "$owner" ] || { echo 'Deployment lock ownership was lost before restoration' >&2; exit 1; }
[ -d "$root" ] && [ ! -L "$root" ] && [ -d "$root/releases" ] && [ ! -L "$root/releases" ] \
    || { echo 'Remote release paths must be real directories during restoration' >&2; exit 1; }
[ ! -L "$root/releases/$failed_commit" ] || { echo 'Failed release path must not be a symlink during restoration' >&2; exit 1; }
[ -f "$lock/switch-intent" ] || exit 3

previous=$(cat "$lock/previous")
previous_commit=''
if [ -n "$previous" ]; then
    previous_commit=${previous#releases/}
    [ "$previous" = "releases/$previous_commit" ] && [ "${#previous_commit}" -eq 40 ] \
        || { echo 'Invalid previous release identity during restoration' >&2; exit 1; }
    case "$previous_commit" in *[!0-9a-f]*) echo 'Invalid previous release identity during restoration' >&2; exit 1;; esac
    [ -d "$root" ] && [ ! -L "$root" ] && [ -d "$root/releases" ] && [ ! -L "$root/releases" ] \
        && [ -d "$root/$previous" ] && [ ! -L "$root/$previous" ] && [ -f "$root/$previous/.artifact.tgz" ] \
        && [ -f "$root/$previous/.artifact.sha256" ] && [ -f "$root/$previous/.ready" ] \
        && [ -f "$root/$previous/release-content.sha256" ] \
        && [ -f "$root/$previous/dist/build-commit" ] \
        && [ "$(tr -d '\n' < "$root/$previous/dist/build-commit")" = "$previous_commit" ] \
        && [ -f "$root/$previous/dist/tool-service-manifest.json" ] \
        && [ -f "$root/$previous/dist/deployment-evidence.json" ] \
        || { echo 'Previous release is incomplete during restoration' >&2; exit 1; }
    [ "$(sha256sum "$root/$previous/.artifact.tgz" | cut -d ' ' -f 1)" = "$(cat "$root/$previous/.artifact.sha256")" ] \
        || { echo 'Previous release failed its artifact digest check during restoration' >&2; exit 1; }
    (cd "$root/$previous" && sha256sum -c release-content.sha256 >/dev/null) \
        || { echo 'Previous release content does not match its retained artifact during restoration' >&2; exit 1; }
    [ -z "$(find "$root/$previous" ! -user root -print -quit)" ] \
        || { echo 'Previous release is not root-owned during restoration' >&2; exit 1; }
    [ -z "$(find "$root/$previous" ! -type l -perm /222 -print -quit)" ] \
        || { echo 'Previous release is writable during restoration' >&2; exit 1; }
    canonical_release=$(cd "$root/$previous" && pwd -P)
    find "$root/$previous" -type l -exec sh -c '
        root=$1; shift
        for link do
            target=$(readlink -f "$link") || exit 1
            [ -e "$target" ] || exit 1
            case "$target" in "$root"|"$root"/*) ;; *) exit 1;; esac
        done
    ' sh "$canonical_release" {} + \
        || { echo 'Previous release has an external or dangling symlink during restoration' >&2; exit 1; }
    ln -sfn "$previous" "$root/current.next"
    mv -Tf "$root/current.next" "$root/current"
else
    rm -f "$root/current"
fi

sudo podman restart "$pod" >/dev/null || { echo 'Restoration restart failed' >&2; exit 1; }
if [ "$remove_created" -eq 1 ] && [ "$(cat "$lock/created")" -eq 1 ]; then
    [ ! -L "$root/current" ] || [ "$(readlink "$root/current")" != "releases/$failed_commit" ] \
        || { echo 'Refusing to delete a selected failed release' >&2; exit 1; }
    rm -rf "$root/releases/$failed_commit"
fi
printf '%s\n' "$previous_commit"
