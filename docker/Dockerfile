FROM node:22-bookworm

ENV DEBIAN_FRONTEND=noninteractive
ENV TZ=Asia/Jerusalem

RUN npm install --global npm@11.21.3 --no-audit --no-fund \
	&& test "$(npm --version)" = "11.21.3"

RUN apt-get update && apt-get install -y \
	git \
	curl \
	unzip \
	python3 \
	make \
	g++ \
	xvfb \
	x11vnc \
	x11-xserver-utils \
	novnc \
	websockify \
	openbox \
	dbus-x11 \
	libgtk-3-0 \
	libnss3 \
	libasound2 \
	libgbm1 \
	libxss1 \
	libxtst6 \
	libnotify4 \
	libsecret-1-0 \
	libatk-bridge2.0-0 \
	fonts-noto-color-emoji \
	&& rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY . .

# The root postinstall provisions Electron and validates SQLite, FFmpeg and esbuild.
RUN OSL_DOCKER_SYSTEM_UNZIP=1 npm ci --no-audit --no-fund \
	&& test -x node_modules/electron/dist/electron \
	&& ELECTRON_RUN_AS_NODE=1 ./node_modules/electron/dist/electron -e '\
const assert = require("node:assert/strict"); \
assert.equal(process.versions.electron, require("electron/package.json").version); \
assert.equal(require("better-sqlite3/package.json").version, "13.2.0"); \
const db = new (require("better-sqlite3"))(":memory:"); \
console.log(process.arch, process.versions.electron, db.prepare("SELECT sqlite_version()").get()); \
db.close()'
RUN npm run build

RUN mkdir -p /root/.config/openskylight

COPY docker/kiosk-touch.js /usr/share/novnc/app/kiosk-touch.js
COPY docker/kiosk.css /usr/share/novnc/app/styles/kiosk.css
COPY docker/desktop.css /usr/share/novnc/app/styles/desktop.css

RUN cp /usr/share/novnc/vnc.html /usr/share/novnc/kiosk.html \
	&& sed -i 's|</head>|<link rel="stylesheet" href="app/styles/kiosk.css"><script defer src="app/kiosk-touch.js"></script></head>|' /usr/share/novnc/kiosk.html \
	&& sed -i 's|</head>|<link rel="stylesheet" href="app/styles/desktop.css"></head>|' /usr/share/novnc/vnc.html

COPY docker/start.sh /start.sh

RUN sed -i 's/\r$//' /start.sh && chmod +x /start.sh

ENV DISPLAY=:99
ENV ELECTRON_DISABLE_SANDBOX=1

EXPOSE 6080 8420

ARG VCS_REF=unknown
LABEL org.opencontainers.image.revision=$VCS_REF

CMD ["/bin/bash", "/start.sh"]
