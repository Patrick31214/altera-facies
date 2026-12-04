# syntax=docker/dockerfile:1.7
# Builds apps/api or apps/worker (ARG APP=api|worker) into a small, non-root runtime image.
ARG NODE_IMAGE=node:22.23-bookworm-slim

FROM ${NODE_IMAGE} AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=true
RUN corepack enable && corepack prepare pnpm@10.28.0 --activate
WORKDIR /repo

FROM base AS build
ARG APP
COPY . .
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --frozen-lockfile
RUN pnpm --filter @af/${APP} build
# A flat production node_modules with only the runtime dependencies of the app and the
# workspace packages it bundles — exactly the versions of pnpm-lock.yaml (injected workspace packages make
# deploy use the lockfile; the legacy mode resolved again and could pick a release minutes old).
RUN --mount=type=cache,id=pnpm,target=/pnpm/store \
    pnpm --filter @af/${APP} --prod --config.node-linker=hoisted --config.inject-workspace-packages=true deploy /out \
 && cp -r apps/${APP}/dist /out/dist \
 && cp -r packages/db/migrations /out/migrations

FROM ${NODE_IMAGE} AS runtime
ARG APP
ENV NODE_ENV=production MIGRATIONS_DIR=/app/migrations NODE_OPTIONS=--enable-source-maps
RUN apt-get update && apt-get install -y --no-install-recommends tini ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=build --chown=node:node /out /app
USER node
EXPOSE 4000 4100
HEALTHCHECK --interval=15s --timeout=5s --start-period=30s --retries=5 \
  CMD node -e "const p=process.env.HEALTH_PORT||4000;fetch('http://127.0.0.1:'+p+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "dist/main.js"]
