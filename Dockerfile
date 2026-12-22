# syntax=docker/dockerfile:1.7

FROM node:24-slim AS base
ENV PNPM_HOME="/pnpm"
ENV COREPACK_HOME="/pnpm/corepack"
ENV PATH="$PNPM_HOME:$PATH"
RUN corepack enable && corepack prepare pnpm@10.28.0 --activate && chmod -R a+rX /pnpm
WORKDIR /app

FROM base AS deps
ENV CI=true
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm fetch --frozen-lockfile

FROM deps AS web
COPY . .
RUN pnpm install --frozen-lockfile --offline --filter "@tx-agent-kit/web..."
RUN pnpm --filter @tx-agent-kit/web build

# Installs only what the API, the worker and the migration script import. `pnpm fetch` left every
# development tool in node_modules, and an install does not remove them.
FROM deps AS app
COPY . .
RUN rm -rf node_modules && pnpm install --prod --frozen-lockfile --offline \
  --filter . --filter "@tx-agent-kit/api..." --filter "@tx-agent-kit/worker..."
RUN rm -rf packages/local-runtime packages/testing packages/tooling

FROM base AS runtime
ARG RELEASE_COMMIT=dev
ENV NODE_ENV=production
ENV PORT=4000
ENV HOST=0.0.0.0
ENV ASSETS_DIR=/app/apps/web/dist
ENV RELEASE_COMMIT=${RELEASE_COMMIT}

COPY --from=app --chown=node:node /app/package.json /app/tsconfig.json /app/project.config.ts ./
COPY --from=app --chown=node:node /app/node_modules ./node_modules
COPY --from=app --chown=node:node /app/packages ./packages
COPY --from=app --chown=node:node /app/apps/api ./apps/api
COPY --from=app --chown=node:node /app/apps/worker ./apps/worker
COPY --from=app --chown=node:node /app/apps/mcp ./apps/mcp
COPY --from=app --chown=node:node /app/scripts/migrate.ts /app/scripts/postgres-migrations.ts ./scripts/
COPY --from=web --chown=node:node /app/apps/web/dist ./apps/web/dist

USER node
EXPOSE 4000

HEALTHCHECK --interval=15s --timeout=5s --retries=5 --start-period=20s \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 4000) + '/health').then((r) => { if (!r.ok) process.exit(1); }).catch(() => process.exit(1))"

CMD ["./node_modules/.bin/tsx", "apps/api/src/index.ts"]

FROM runtime AS worker
HEALTHCHECK NONE
CMD ["./node_modules/.bin/tsx", "apps/worker/src/index.ts"]
