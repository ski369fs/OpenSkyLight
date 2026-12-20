#!/bin/bash

set -e

export DISPLAY=:99

Xvfb :99 -screen 0 1920x1080x24 -ac -nolisten tcp &

sleep 2

xset s off

openbox &

x11vnc -display :99 -forever -shared -nopw -localhost -rfbport 5900 -cursor none -nocursorpos &

websockify --web=/usr/share/novnc/ 6080 localhost:5900 &

cd /app

exec ./node_modules/electron/dist/electron . --kiosk --no-sandbox
