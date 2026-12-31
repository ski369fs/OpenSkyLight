#!/usr/bin/env bash
# Owner-operated cold rehearsal. Never stops a container or writes to its profile.
set -euo pipefail
umask 077
fail() { echo "$*" >&2; exit 1; }
[[ $# == 3 && $EUID == 0 ]] || fail 'Use sudo bash docker/kitchen-rehearsal.sh CONTAINER PROFILE BACKUP_PARENT'
name=$1
profile=$(realpath "$2")
parent=$(realpath "$3")
[[ -d $parent && -d $profile && $profile != / && $parent/ != "$profile/"* ]] || fail 'Invalid isolation'
[[ -f $profile/openskylight.db && ! -L $profile/openskylight.db ]] || fail 'Database missing'
[[ -f docker/kitchen-rehearsal.mjs ]] || fail 'Run from the verified candidate checkout'
status=$(git -c safe.directory="$PWD" status --porcelain)
[[ -z $status ]] || fail 'Use a clean checkout'
rev=$(git -c safe.directory="$PWD" rev-parse HEAD)
candidate="openskylight:family-v1.6.0-rc-${rev:0:12}"
image=$(docker image inspect --format '{{.Id}}' "$candidate")
[[ $(docker image inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$image") == "$rev" ]] || fail 'Candidate mismatch'
old=$(docker inspect --type container --format '{{.Image}}' "$name")
mount=$(docker inspect --type container --format '{{range .Mounts}}{{if eq .Destination "/root/.config/openskylight"}}{{.Source}}{{end}}{{end}}' "$name")
[[ -n $mount && $(realpath "$mount") == "$profile" ]] || fail 'Profile mismatch'
cold() {
  [[ $(docker inspect --type container --format '{{.State.Status}}' "$name") == exited ]] || fail 'Stop the original stack with Portainer before rehearsal'
}
cold
# Abort on copy errors. Keep all artifacts separate for deliberate owner review.
work=$(mktemp -d "$parent/kitchen-$(date +%Y%m%d-%H%M%S)-XXXXXX")
echo "Rehearsal directory: $work"
echo "$old" > "$work/previous-image-id"
echo "$image" > "$work/candidate-image-id"
cp -a "$profile" "$work/backup"
cold
diff -qr "$profile" "$work/backup" >/dev/null
cp -a "$work/backup" "$work/restored"
diff -qr "$work/backup" "$work/restored" >/dev/null
cold
run() {
  local runtime=$1 copy=$2 mode=$3
  docker run --rm --pull never --network none --read-only --cap-drop ALL \
    --security-opt no-new-privileges --tmpfs /tmp:rw,nosuid,nodev,noexec,size=512m \
    --mount "type=bind,src=$copy,dst=/snapshot,readonly" \
    --mount "type=bind,src=$PWD/docker/kitchen-rehearsal.mjs,dst=/app/docker/kitchen-rehearsal.mjs,readonly" \
    --entrypoint node "$runtime" --experimental-strip-types /app/docker/kitchen-rehearsal.mjs "$mode" /snapshot
}
run "$old" "$work/backup" check
run "$image" "$work/backup" migrate
run "$old" "$work/restored" restore
cold
diff -qr "$profile" "$work/backup" >/dev/null
echo 'PASS: cold profile comparison, isolated schema 3 to 7 upgrade and previous-runtime schema 3 restore check'
