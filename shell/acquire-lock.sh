#!/bin/sh
set -eu

root=$1
target=$2
owner=$3
case "$owner" in *[!A-Za-z0-9._-]*|'') echo 'Invalid deployment lock owner' >&2; exit 1;; esac
marker="${root%/src}/target-id"
[ -f "$marker" ] && [ "$(cat "$marker")" = "$target" ] || { echo 'Remote target identity does not match descriptor' >&2; exit 1; }
[ -d "$root" ] && [ ! -L "$root" ] || { echo 'Remote release root must be a real directory' >&2; exit 1; }
if [ -e "$root/releases" ] || [ -L "$root/releases" ]; then
    [ -d "$root/releases" ] && [ ! -L "$root/releases" ] || { echo 'Remote releases container must be a real directory' >&2; exit 1; }
fi
if [ -e "$root/.deploy-lock-claims" ] || [ -L "$root/.deploy-lock-claims" ]; then
    [ -d "$root/.deploy-lock-claims" ] && [ ! -L "$root/.deploy-lock-claims" ] || { echo 'Deployment lock claims must use a real directory' >&2; exit 1; }
fi
claim="$root/.deploy-lock-claims/$owner"
lock="$root/.deploy-lock"
[ ! -e "$claim" ] && [ ! -L "$claim" ] || { echo 'A stale claim exists for this deployment owner' >&2; exit 1; }
[ ! -e "$root/releases" ] || [ -d "$root/releases" ] || exit 1
[ ! -e "$root/.deploy-lock-claims" ] || [ -d "$root/.deploy-lock-claims" ] || exit 1
[ -e "$root/releases" ] || mkdir "$root/releases"
[ -e "$root/.deploy-lock-claims" ] || mkdir "$root/.deploy-lock-claims"
mkdir "$claim" || { echo 'A stale claim exists for this deployment owner' >&2; exit 1; }
printf '%s\n' "$owner" > "$claim/owner"
if ! ln -sT ".deploy-lock-claims/$owner" "$lock"; then
    rm -rf "$claim"
    echo 'Another deployment owns the environment lock' >&2
    exit 1
fi
