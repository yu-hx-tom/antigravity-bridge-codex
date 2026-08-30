FROM node:22-bookworm-slim

ARG CLIPROXY_VERSION=7.2.132
ARG CLIPROXY_SHA256=edb8456c27542f2f5d1d0854d5323a81d3128d4665edf90576ed021f079a33fe
ARG BUILD_PROXY=http://192.168.5.21:3755

ENV HTTP_PROXY=${BUILD_PROXY} \
    HTTPS_PROXY=${BUILD_PROXY} \
    http_proxy=${BUILD_PROXY} \
    https_proxy=${BUILD_PROXY}

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY . .

# Use the official Linux build. Mihomo is intentionally not bundled.
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates wget \
    && rm -rf /var/lib/apt/lists/* \
    && mkdir -p /app/bin \
    && wget -q -O /tmp/cliproxy.tar.gz "https://github.com/router-for-me/CLIProxyAPI/releases/download/v${CLIPROXY_VERSION}/CLIProxyAPI_${CLIPROXY_VERSION}_linux_amd64_no-plugin.tar.gz" \
    && echo "${CLIPROXY_SHA256}  /tmp/cliproxy.tar.gz" | sha256sum -c - \
    && tar -xzf /tmp/cliproxy.tar.gz -C /app/bin \
    && binary="$(find /app/bin -maxdepth 2 -type f -iname 'cli-proxy-api*' | head -n 1)" \
    && test -n "$binary" \
    && if [ "$binary" != "/app/bin/cli-proxy-api" ]; then mv "$binary" /app/bin/cli-proxy-api; fi \
    && chmod 0755 /app/bin/cli-proxy-api \
    && rm -f /tmp/cliproxy.tar.gz

ENV NODE_ENV=production \
    BRIDGE_DATA_DIR=/data \
    BRIDGE_HOST=0.0.0.0 \
    BRIDGE_PORT=8787

EXPOSE 8787
VOLUME ["/data"]

CMD ["node", "server.mjs"]
