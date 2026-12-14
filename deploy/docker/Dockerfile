# syntax=docker/dockerfile:1.7
#
# Build the dashboard and server bundles, then keep only the runtime artifacts
# in the final image. The Bun server bundle contains the application and the
# database package; migrations are copied separately because they are read at
# startup and are not embedded in the JavaScript bundle.
FROM oven/bun:1.4-alpine AS build
WORKDIR /app
COPY package.json bun.lock tsconfig.base.json biome.json ./
COPY apps ./apps
COPY packages ./packages
COPY scripts ./scripts
RUN bun install --frozen-lockfile
RUN bun run build

FROM oven/bun:1.4-alpine AS runtime
RUN addgroup -S -g 10001 monitoring \
 && adduser -S -D -H -u 10001 -G monitoring -h /var/lib/monitoring monitoring \
 && mkdir -p /var/lib/monitoring /opt/monitoring/artifacts/agent /app \
 && chown -R monitoring:monitoring /var/lib/monitoring /opt/monitoring
WORKDIR /app
ENV NODE_ENV=production \
    APP_PORT=3000 \
    AGENT_PORT=3001 \
    DATA_DIR=/var/lib/monitoring \
    DATABASE_PATH=/var/lib/monitoring/monitoring.sqlite \
    BACKUP_DIR=/var/lib/monitoring/backups \
    STATIC_DIR=/app/apps/web/dist \
    AGENT_ARTIFACTS_DIR=/opt/monitoring/artifacts/agent
COPY --from=build --chown=monitoring:monitoring /app/package.json ./package.json
COPY --from=build --chown=monitoring:monitoring /app/apps/server/dist ./apps/server/dist
COPY --from=build --chown=monitoring:monitoring /app/apps/web/dist ./apps/web/dist
COPY --from=build --chown=monitoring:monitoring /app/packages/database/migrations ./packages/database/migrations

# The application writes its SQLite database and backups below /var/lib/monitoring.
# Mount a volume there. Agent release artifacts can be mounted read-only.
VOLUME ["/var/lib/monitoring"]
USER monitoring
EXPOSE 3000 3001
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD bun -e "fetch('http://127.0.0.1:3000/api/v1/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["bun", "apps/server/dist/index.js"]
