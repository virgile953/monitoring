# syntax=docker/dockerfile:1.7
FROM oven/bun:1.4-alpine AS build
WORKDIR /app
COPY package.json bun.lock tsconfig.base.json biome.json ./
COPY apps ./apps
COPY packages ./packages
COPY scripts ./scripts
RUN bun install --frozen-lockfile
RUN bun run build:web
RUN bun run build:server

FROM oven/bun:1.4-alpine AS runtime
RUN addgroup -S -g 10001 monitoring \
 && adduser -S -D -H -u 10001 -G monitoring -h /var/lib/monitoring monitoring \
 && mkdir -p /var/lib/monitoring /app && chown -R monitoring:monitoring /var/lib/monitoring
WORKDIR /app
ENV NODE_ENV=production \
    APP_PORT=3000 \
    AGENT_PORT=3001 \
    DATA_DIR=/var/lib/monitoring \
    DATABASE_PATH=/var/lib/monitoring/monitoring.sqlite
COPY --from=build --chown=monitoring:monitoring /app /app
RUN mkdir -p /opt/monitoring/artifacts/agent && chown -R monitoring:monitoring /opt/monitoring
USER monitoring
EXPOSE 3000 3001
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD bun -e "fetch('http://127.0.0.1:3000/api/v1/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["bun", "apps/server/dist/index.js"]
