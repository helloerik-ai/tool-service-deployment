#!/bin/sh

verify_public() {
    public_origin=$1
    expected_commit=$2
    expected_revision=$3
    expected_digest=$4
    expected_manifest=$5
    health=$(curl --fail --silent --show-error --connect-timeout 5 --max-time 10 "$public_origin/health" 2>/dev/null) || return 1
    printf '%s' "$health" | node -e '
const health = JSON.parse(require("fs").readFileSync(0, "utf8"));
const [commit, digest] = process.argv.slice(1);
if (health.status !== "ready" || health.buildCommit !== commit
    || health.manifestRevision !== Number(process.argv[3])
    || health.manifestDigest !== digest) process.exit(1);
' "$expected_commit" "$expected_digest" "$expected_revision" || return 1
    [ "$(curl --fail --silent --show-error --connect-timeout 5 --max-time 10 "$public_origin/.well-known/erik-tool-service.json" 2>/dev/null || true)" = "$expected_manifest" ]
}
