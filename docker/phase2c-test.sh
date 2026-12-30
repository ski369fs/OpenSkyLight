#!/usr/bin/env bash
# Only build a committed candidate or test it in disposable containers.
set -euo pipefail
[[ $# == 1 && ( $1 == build || $1 == offline ) ]] || { echo "Usage: $0 build|offline" >&2; exit 2; }
revision=$(git rev-parse --verify HEAD)
family=$(git show "$revision:package.json" | sed -n 's/^  "familyVersion": "\([^"]*\)",*$/\1/p')
[[ $family =~ ^family-v[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo 'Invalid familyVersion' >&2; exit 1; }
image="openskylight:$family-rc-${revision:0:12}"
binary=/app/node_modules/electron/dist/electron
fail() { echo "$*" >&2; exit 1; }

[[ -z $(git rev-parse --show-prefix) ]] || fail "Run from the repository root"
status=$(git status --porcelain)
[[ -z $status ]] || fail "Use a clean checkout of the approved revision"
docker_cmd=(docker)
if ! docker info >/dev/null 2>&1; then docker_cmd=(sudo docker); fi
d() { "${docker_cmd[@]}" "$@"; }

check_image() {
	[[ $(d image inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$image") == "$revision" ]] || fail 'Wrong image revision'
}
check_boot() {
	local i
	for i in {1..30}; do
		[[ $(d inspect --format '{{.State.Running}}' "$1") == true ]] || break
		if d exec -e ELECTRON_RUN_AS_NODE=1 "$1" "$binary" -e '
			const fs = require("node:fs")
			const assert = require("node:assert/strict")
			assert.equal(fs.readlinkSync("/proc/1/exe"), process.execPath)
			const db = new (require("better-sqlite3"))("/root/.config/openskylight/openskylight.db", {readonly:true})
			assert.equal(db.pragma("user_version", {simple:true}), 5)
			assert.deepEqual(db.pragma("foreign_key_check"), [])
			assert.equal(db.pragma("quick_check", {simple:true}), "ok")
			db.close()
			async function checkPage(page, style, other) {
				const base = "http://127.0.0.1:6080/"
				const response = await fetch(base + page)
				const html = await response.text()
				assert.ok(response.ok && html.includes("noVNC_container"))
				assert.ok(html.includes("app/styles/" + style) && !html.includes("app/styles/" + other))
				assert.equal(html.includes("app/kiosk-touch.js"), page === "kiosk.html")
				if (page === "kiosk.html") assert.ok((await fetch(base + "app/kiosk-touch.js")).ok)
				const css = await fetch(base + "app/styles/" + style)
				assert.ok(css.ok && (await css.text()).includes("cursor:"))
			}
			Promise.all([
				checkPage("kiosk.html", "kiosk.css", "desktop.css"),
				checkPage("vnc.html", "desktop.css", "kiosk.css")
			]).catch(() => process.exit(1))
		' 2>/dev/null; then return 0; fi
		sleep 2
	done
	d inspect --format 'State={{.State.Status}} Exit={{.State.ExitCode}} Error={{.State.Error}}' "$1" >&2 || true
	d logs --tail 50 "$1" >&2 || true
	fail "Disposable startup check failed"
}

if [[ $1 == build ]]; then
	git archive --format=tar "$revision" | d build --build-arg "VCS_REF=$revision" -t "$image" -f docker/Dockerfile -
	check_image
	d image inspect --format "{{.Id}} {{.Architecture}}" "$image"
	echo "Candidate: $image ($revision)"
	exit 0
fi

check_image
d run --rm --network none --entrypoint /bin/sh "$image" -ec '
	test "$(npm -v)" = 11.21.3
	test -x node_modules/electron/dist/electron
	node scripts/verify-install.mjs
	node -v
'
# Disposable writable layer only. Never attach a NAS data directory here.
id=$(d run -d --network none --shm-size=512m "$image")
trap 'd rm -f "$id" >/dev/null' EXIT
check_boot "$id"
d exec -e ELECTRON_RUN_AS_NODE=1 "$id" "$binary" -e '
	const db = new (require("better-sqlite3"))("/tmp/restart.db")
	db.exec("CREATE TABLE probe AS SELECT 42 AS n")
	console.log(process.versions.electron, process.versions.modules, db.prepare("SELECT sqlite_version()").get())
	console.log(Object.keys(require.cache).filter(p => p.endsWith(".node")))
	db.close()
'
for attempt in 1 2 3; do
	echo "Disposable restart $attempt/3"
	d restart "$id"
	check_boot "$id"
	d exec -e ELECTRON_RUN_AS_NODE=1 "$id" "$binary" -e '
		const db = new (require("better-sqlite3"))("/tmp/restart.db", {readonly:true})
		require("node:assert/strict").equal(db.prepare("SELECT n FROM probe").get().n, 42)
		db.close()
	'
done
echo 'Offline boot, SQLite and three container restarts passed'
