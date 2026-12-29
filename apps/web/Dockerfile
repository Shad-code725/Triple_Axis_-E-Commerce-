# syntax=docker/dockerfile:1
# The web app image (Sprint 5 task 6; ADR 0006, ECS Fargate). Build from the repository root:
#   docker build -f apps/web/Dockerfile -t mercado-atlas/web .
# Built once in CI and promoted unchanged (Architecture 8.2). Next.js standalone output on a distroless
# base (no shell, no package manager), run as a non-root user; only the files the server traces, so no
# sources, tests, .git or .env (ASVS V13.4.1, V15.2.3). Settings such as UPLOAD_ORIGIN come from the
# environment at start. In staging the load balancer sends /api/v1 to the API before it reaches this app,
# so the local rewrite to API_URL is not used there.
#
# An optional build secret "build_ca" adds a CA for a TLS-intercepting proxy at build time; it is
# mounted for the one step and never stored in a layer.

FROM node:26-trixie-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e AS build
ENV CI=true NEXT_TELEMETRY_DISABLED=1
WORKDIR /repo
RUN --mount=type=secret,id=build_ca \
    if [ -s /run/secrets/build_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/build_ca npm_config_cafile=/run/secrets/build_ca; fi; \
    npm install -g --no-fund --no-audit pnpm@12.26.0
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/web/package.json apps/web/
RUN --mount=type=secret,id=build_ca \
    if [ -s /run/secrets/build_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/build_ca npm_config_cafile=/run/secrets/build_ca; fi; \
    pnpm install --frozen-lockfile --filter @mercado-atlas/web...
COPY packages/shared packages/shared
COPY apps/web apps/web
RUN pnpm --filter @mercado-atlas/shared build \
    && NEXT_STANDALONE=1 pnpm --filter @mercado-atlas/web build \
    && cp -r apps/web/.next/static apps/web/.next/standalone/apps/web/.next/static \
    && rm -f apps/web/.next/standalone/.env* apps/web/.next/standalone/apps/web/.env*

FROM gcr.io/distroless/nodejs26-debian13:nonroot@sha256:1999add58ac3e8267655ac284abb7a518edd4bc39c2d41fa77beb50844421661
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOSTNAME=0.0.0.0
WORKDIR /app
COPY --from=build --chown=0:0 /repo/apps/web/.next/standalone ./
USER 65532:65532
EXPOSE 3000
CMD ["apps/web/server.js"]
