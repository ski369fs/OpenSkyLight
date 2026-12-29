#!/bin/bash

set -e

export DISPLAY=:99

# Only this container's entrypoint owns :99. Its private /tmp survives restart.
rm -f -- /tmp/.X99-lock /tmp/.X11-unix/X99
run_xvfb() {
	local status=0
	Xvfb :99 -screen 0 1920x1080x24 -ac -nolisten tcp || status=$?
	echo "Xvfb exited unexpectedly on $DISPLAY (status $status)" >&2
	# After exec, the entrypoint PID belongs to Electron. Stop a headless kiosk.
	if [[ $$ == 1 && /proc/1/exe -ef /app/node_modules/electron/dist/electron ]]; then
		kill -TERM "$$"
	fi
	return 1
}
run_xvfb &
display_job=$!

wait_for_display() {
	local deadline=$((SECONDS + 20))
	while (( SECONDS < deadline )); do
		if ! kill -0 "$display_job" 2>/dev/null; then
			echo "Cannot start kiosk without Xvfb on $DISPLAY" >&2
			return 1
		fi
		if timeout -k 1s 1s xset q >/dev/null 2>&1; then
			return 0
		fi
		sleep 0.25
	done
	echo "Xvfb on $DISPLAY did not become ready within 20 seconds" >&2
	return 1
}

wait_for_display

xset s off

openbox &

# X11 input is shared. Only release orphaned input when the last viewer leaves.
x11vnc -display :99 -forever -shared -nopw -localhost -rfbport 5900 -cursor none -nocursorpos \
	-gone 'if [ "$RFB_CLIENT_COUNT" = 0 ]; then python3 -I /app/docker/release-input.py; fi' &

websockify --web=/usr/share/novnc/ 6080 localhost:5900 &

cd /app

exec ./node_modules/electron/dist/electron . --kiosk --no-sandbox
