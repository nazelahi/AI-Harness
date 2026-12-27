FROM node:22.18-slim AS builder
WORKDIR /app

COPY package.json bun.lock* package-lock.json* ./
COPY native ./native
RUN npm install --no-audit --no-fund --ignore-scripts

COPY index.html tsconfig.json vite.config.ts ./
COPY public ./public
COPY src ./src
RUN npm run build

FROM node:22.18-slim AS runner
WORKDIR /app

ENV NODE_ENV=production \
    PORT=3000 \
    BIND_HOST=0.0.0.0 \
    CALIBRAIN_DATA_DIR=/data \
    CALIBRAIN_DISABLE_ENV_FILE_WRITE=1

COPY package.json ./
COPY native ./native
RUN npm install --omit=dev --no-audit --no-fund --ignore-scripts \
    && mkdir -p /data \
    && chown -R node:node /app /data

COPY --chown=node:node server.ts ./
COPY --chown=node:node server ./server
COPY --chown=node:node --from=builder /app/dist ./dist

USER node
EXPOSE 3000
VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "server.ts"]
