# syntax=docker/dockerfile:1
# The API image (Sprint 5 task 6; ADR 0006, ECS Fargate). Build from the repository root:
#   docker build -f apps/api/Dockerfile -t mercado-atlas/api .
# Built once in CI and promoted unchanged (Architecture 8.2). Runs as a non-root user on a distroless base
# (no shell, no package manager); holds the compiled code and production dependencies only: no sources,
# tests, .git or .env (ASVS V13.4.1, V15.2.3). Secrets come from the environment at start (ADR 0006).
#
# An optional build secret "build_ca" adds a CA for a TLS-intercepting proxy at build time; it is
# mounted for the one step and never stored in a layer.

FROM node:26-trixie-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e AS build
ENV CI=true
WORKDIR /repo
RUN --mount=type=secret,id=build_ca \
    if [ -s /run/secrets/build_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/build_ca npm_config_cafile=/run/secrets/build_ca; fi; \
    npm install -g --no-fund --no-audit pnpm@12.26.0
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/api/package.json apps/api/
RUN --mount=type=secret,id=build_ca \
    if [ -s /run/secrets/build_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/build_ca npm_config_cafile=/run/secrets/build_ca; fi; \
    pnpm install --frozen-lockfile --filter @mercado-atlas/api...
COPY packages/shared packages/shared
COPY apps/api apps/api
RUN pnpm --filter @mercado-atlas/shared build && pnpm --filter @mercado-atlas/api build
# A folder with the API, its compiled workspace dependency and production node_modules only.
RUN --mount=type=secret,id=build_ca \
    if [ -s /run/secrets/build_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/build_ca npm_config_cafile=/run/secrets/build_ca; fi; \
    pnpm --filter @mercado-atlas/api deploy --prod --legacy /out \
    && rm -rf /out/src /out/tsconfig*.json /out/Dockerfile

FROM gcr.io/distroless/nodejs26-debian13:nonroot@sha256:1999add58ac3e8267655ac284abb7a518edd4bc39c2d41fa77beb50844421661
ENV NODE_ENV=production PORT=3001
WORKDIR /app
COPY --from=build --chown=0:0 /out ./
USER 65532:65532
EXPOSE 3001
CMD ["dist/main.js"]
