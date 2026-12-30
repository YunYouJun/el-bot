ARG BASE_IMAGE=node:24.22.1-alpine
FROM ${BASE_IMAGE}
WORKDIR /app
ENV NODE_ENV=production PORT=8080 HOST=0.0.0.0 RELEASE_RELAY_PATH=/webhooks/el-bot/release RELEASE_BRIDGE_SOCKET=/bridge/notify.sock
COPY --chown=node:node relay.mjs ./
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
  CMD node -e "const p = process.env.RELEASE_RELAY_PATH || '/webhooks/el-bot/release'; fetch('http://127.0.0.1:' + (process.env.PORT || 8080) + p + '/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"
ENTRYPOINT ["node", "relay.mjs"]
