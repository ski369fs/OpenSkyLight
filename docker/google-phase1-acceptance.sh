#!/usr/bin/env bash
# Run only against the already-built Phase 1 image. No host data or published ports.
set -euo pipefail
base=54210dcd6afd30d5276748a73342ed99847778a5
image="openskylight:family-v1.5.0-rc-${base:0:12}"
suite=tests/unit/googleAuthorization.test.ts
fail() { echo "$*" >&2; exit 1; }
[[ -z $(git rev-parse --show-prefix) && -f $suite ]] || fail 'Run from the test checkout root'
[[ -z $(git status --porcelain) ]] || fail 'Use a clean checkout'
git diff --quiet "$base" HEAD -- src package.json package-lock.json docker/Dockerfile vitest.config.ts scripts/run-vitest.mjs \
    || fail 'Application or runner differs from the approved image'
docker_cmd=(docker)
if ! docker info >/dev/null 2>&1; then docker_cmd=(sudo docker); fi
d() { "${docker_cmd[@]}" "$@"; }
id=$(d image inspect --format '{{.Id}}' "$image")
[[ $(d image inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$id") == "$base" ]] \
    || fail 'Unexpected candidate revision'
echo "Phase 1 runtime $id, acceptance suite $(git rev-parse HEAD)"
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
# Supply only the committed test file, via stdin, to the disposable writable layer.
git show "HEAD:$suite" | d "${run[@]}" -i -v "$keys:/fixture-keys:ro" \
    -e FH_DISPOSABLE_KEYS=1 --entrypoint /bin/sh "$id" -ec '
    cd /app
    cat > tests/unit/googleAuthorization.test.ts
    exec node scripts/run-vitest.mjs run tests/unit/googleAuthorization.test.ts --reporter=verbose --testTimeout=30000
'
echo 'Phase 1 synthetic migration, restoration, restrictions and account isolation passed.'
