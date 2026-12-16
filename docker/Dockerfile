FROM node:22-bookworm

ENV DEBIAN_FRONTEND=noninteractive
ENV TZ=Asia/Jerusalem

RUN apt-get update && apt-get install -y \
	git \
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

COPY package*.json ./
COPY . .

RUN npm ci
RUN npm run build

RUN mkdir -p /root/.config/openskylight

COPY docker/kiosk.css /usr/share/novnc/app/styles/kiosk.css

RUN cp /usr/share/novnc/vnc.html /usr/share/novnc/kiosk.html \
	&& sed -i 's|</head>|<link rel="stylesheet" href="app/styles/kiosk.css"></head>|' /usr/share/novnc/kiosk.html

COPY docker/start.sh /start.sh

RUN sed -i 's/\r$//' /start.sh && chmod +x /start.sh

ENV DISPLAY=:99
ENV ELECTRON_DISABLE_SANDBOX=1

EXPOSE 6080 8420

CMD ["/bin/bash", "/start.sh"]
