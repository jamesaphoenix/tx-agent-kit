# syntax=docker/dockerfile:1.7

FROM node:24-slim AS base
ENV PNPM_HOME="/pnpm"
ENV COREPACK_HOME="/pnpm/corepack"
ENV PATH="$PNPM_HOME:$PATH"
RUN corepack enable && corepack prepare pnpm@10.28.0 --activate && chmod -R a+rX /pnpm
WORKDIR /app

FROM base AS deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm fetch --frozen-lockfile

FROM deps AS builder
ENV CI=true
COPY . .
RUN pnpm install --frozen-lockfile --offline
RUN pnpm --filter @tx-agent-kit/web build
RUN pnpm install --prod --frozen-lockfile --offline
RUN rm -rf packages/tooling packages/testing

FROM base AS runtime
ARG RELEASE_COMMIT=dev
ENV NODE_ENV=production
ENV PORT=4000
ENV HOST=0.0.0.0
ENV ASSETS_DIR=/app/apps/web/dist
ENV RELEASE_COMMIT=${RELEASE_COMMIT}

COPY --from=builder --chown=node:node /app/package.json /app/pnpm-workspace.yaml /app/pnpm-lock.yaml ./
COPY --from=builder --chown=node:node /app/tsconfig.json /app/project.config.ts ./
COPY --from=builder --chown=node:node /app/drizzle.control.config.ts /app/drizzle.tenant.config.ts ./
COPY --from=builder --chown=node:node /app/node_modules ./node_modules
COPY --from=builder --chown=node:node /app/packages ./packages
COPY --from=builder --chown=node:node /app/apps/api ./apps/api
COPY --from=builder --chown=node:node /app/apps/worker ./apps/worker
COPY --from=builder --chown=node:node /app/apps/mcp ./apps/mcp
COPY --from=builder --chown=node:node /app/apps/web/package.json ./apps/web/package.json
COPY --from=builder --chown=node:node /app/apps/web/dist ./apps/web/dist
COPY --from=builder --chown=node:node /app/scripts/migrate.ts /app/scripts/postgres-connections.ts /app/scripts/postgres-migrations.ts ./scripts/
COPY --from=builder --chown=node:node /app/scripts/worktree ./scripts/worktree

USER node
EXPOSE 4000

HEALTHCHECK --interval=15s --timeout=5s --retries=5 --start-period=20s \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 4000) + '/health').then((r) => { if (!r.ok) process.exit(1); }).catch(() => process.exit(1))"

CMD ["./node_modules/.bin/tsx", "apps/api/src/index.ts"]

FROM runtime AS worker
HEALTHCHECK NONE
CMD ["./node_modules/.bin/tsx", "apps/worker/src/index.ts"]
