# syntax=docker/dockerfile:1.7
# Test servers only (SERVER_ROLE=test, compose profile "test"): the development seed run as the demo-data
# command (infra/scripts/demo-data.sh). It is never part of a production deploy: the production images
# (node-app, web, portal, site) contain no seed. The seed itself refuses to run on a server whose
# SERVER_ROLE is not "test".
ARG NODE_IMAGE=node:22.23-bookworm-slim

FROM ${NODE_IMAGE}
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=true NEXT_TELEMETRY_DISABLED=1
RUN corepack enable && corepack prepare pnpm@10.28.0 --activate \
 && apt-get update && apt-get install -y --no-install-recommends tini ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /repo
COPY --chown=node:node . .
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --frozen-lockfile --filter @af/api... \
 && chown -R node:node /repo
USER node
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["pnpm", "--filter", "@af/api", "exec", "tsx", "scripts/seed.ts"]
