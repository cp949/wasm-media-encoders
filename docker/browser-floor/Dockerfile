FROM docker.io/library/node:22.24.0-bookworm

RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates curl unzip fonts-liberation libasound2 libatk-bridge2.0-0 \
    libatk1.0-0 libcups2 libdbus-1-3 libgbm1 libgtk-3-0 libnspr4 libnss3 \
    libx11-xcb1 libxcomposite1 libxdamage1 libxfixes3 libxrandr2 libxss1 libxtst6 libxcb-dri3-0 \
    && rm -rf /var/lib/apt/lists/*

ARG CHROMIUM_REVISION
ARG CHROMIUM_SHA256
RUN curl -fsSL --retry 3 -o /tmp/chromium.zip \
      "https://storage.googleapis.com/chromium-browser-snapshots/Linux_x64/${CHROMIUM_REVISION}/chrome-linux.zip" \
    && echo "${CHROMIUM_SHA256}  /tmp/chromium.zip" | sha256sum -c - \
    && unzip -q /tmp/chromium.zip -d /opt \
    && rm /tmp/chromium.zip

ENV CHROME_BIN=/opt/chrome-linux/chrome
WORKDIR /repo
