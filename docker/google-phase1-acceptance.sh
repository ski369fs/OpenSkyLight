#!/usr/bin/env bash
# Run only against the matching candidate image. No host data or published ports.
set -euo pipefail
base=$(git rev-parse --verify HEAD)
family=$(git show "$base:package.json" | sed -n 's/^  "familyVersion": "\([^"]*\)",*$/\1/p')
[[ $family =~ ^family-v[0-9]+\.[0-9]+\.[0-9]+$ ]] || exit 1
image="openskylight:$family-rc-${base:0:12}"
suite=tests/unit/googleAuthorization.test.ts
fail() { echo "$*" >&2; exit 1; }
[[ -z $(git rev-parse --show-prefix) && -f $suite ]] || fail 'Run from the test checkout root'
[[ -z $(git status --porcelain) ]] || fail 'Use a clean checkout'
docker_cmd=(docker)
if ! docker info >/dev/null 2>&1; then docker_cmd=(sudo docker); fi
d() { "${docker_cmd[@]}" "$@"; }
id=$(d image inspect --format '{{.Id}}' "$image")
[[ $(d image inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$id") == "$base" ]] \
    || fail 'Unexpected candidate revision'
echo "Calendar runtime $id, acceptance suite $(git rev-parse HEAD)"
# Docker assigns a fresh volume name. Only containers labelled for this run may be removed.
keys=$(d volume create --label familyhub.phase1=disposable)
[[ $keys =~ ^[a-f0-9]{64}$ ]] || fail 'Unexpected disposable volume name'
name="fh-google-${keys:0:16}"
cleanup() {
    local result=$?
    trap - EXIT
    if [[ $(d inspect --type container --format '{{index .Config.Labels "familyhub.phase1"}}' "$name" 2>/dev/null || :) == "$keys" ]]; then
        d rm -f "$name" >/dev/null || result=1
    fi
    d volume rm "$keys" >/dev/null || result=1
    exit "$result"
}
trap cleanup EXIT
trap 'exit 130' INT TERM HUP
run=(run --rm --pull never --network none --name "$name" --label "familyhub.phase1=$keys"
    --security-opt no-new-privileges --cap-drop ALL --tmpfs /tmp:rw,nosuid,nodev,size=256m)
d "${run[@]}" -v "$keys:/fixture-keys" --entrypoint node "$id" -e '
    const {writeFileSync} = require("node:fs")
    const {randomBytes} = require("node:crypto")
    for (const name of ["key","wrong","short","unsafe"]) {
        writeFileSync("/fixture-keys/" + name, randomBytes(name === "short" ? 31 : 32),
            {flag:"wx", mode:name === "unsafe" ? 0o644 : 0o400})
    }
'
d "${run[@]}" -v "$keys:/fixture-keys:ro" \
    -e FH_DISPOSABLE_KEYS=1 --entrypoint /bin/sh "$id" -ec '
    cd /app
    exec node scripts/run-vitest.mjs run tests/unit/googleAuthorization.test.ts tests/unit/calendarManagement.test.ts tests/unit/googleReliability.test.ts tests/unit/companion.test.ts --reporter=verbose --testTimeout=30000
'
echo 'Calendar splits, moves, watches, companion streaming, reliability, management, synthetic migration, restoration, restrictions and account isolation passed.'
