FROM ghcr.io/marcus100/base/node:24-alpine@sha256:c20202e30389495313c0525dea9595a486ff2b09dda6bdf40bf95706e2498a54 AS base
# Bump this date when Alpine publishes a fix: BuildKit would otherwise reuse the cached
# `apk upgrade` layer and keep shipping the old packages (musl 1.2.6-r2, 2026-11-07).
ARG ALPINE_PATCH_DATE=2026-12-18
RUN echo "Alpine patch date ${ALPINE_PATCH_DATE}" && apk upgrade --no-cache

# Applications and migrations run directly with Node; keep package managers in builders.
FROM base AS runtime-base
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack /opt/yarn-v* && \
    rm -f /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
          /usr/local/bin/pnpm /usr/local/bin/pnpx /usr/local/bin/yarn /usr/local/bin/yarnpkg

FROM base AS build-base
ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"
RUN corepack enable pnpm

FROM build-base AS source
WORKDIR /app

COPY package.json pnpm-workspace.yaml pnpm-lock.yaml turbo.json ./
COPY apps/web/account/package.json apps/web/account/
COPY apps/web/admin/package.json apps/web/admin/
COPY apps/web/auth/package.json apps/web/auth/
COPY apps/web/babydoll/package.json apps/web/babydoll/
COPY apps/web/bookings/package.json apps/web/bookings/
COPY apps/web/cap/package.json apps/web/cap/
COPY apps/web/cms/package.json apps/web/cms/
COPY apps/web/commit/package.json apps/web/commit/
COPY apps/web/gaa/package.json apps/web/gaa/
COPY apps/web/games/package.json apps/web/games/
COPY apps/web/learn/package.json apps/web/learn/
COPY apps/pwa/printix/package.json apps/pwa/printix/
COPY apps/pwa/shopkeeper/package.json apps/pwa/shopkeeper/
COPY apps/pwa/salesbus/package.json apps/pwa/salesbus/
COPY apps/pwa/janitor/package.json apps/pwa/janitor/
COPY apps/pwa/bus/package.json apps/pwa/bus/
COPY apps/pwa/carpark/package.json apps/pwa/carpark/
COPY apps/web/docs/package.json apps/web/docs/
COPY apps/web/elections/package.json apps/web/elections/
COPY apps/web/events/package.json apps/web/events/
COPY apps/web/gaa-admin/package.json apps/web/gaa-admin/
COPY apps/web/gms/package.json apps/web/gms/
COPY apps/web/gmsdash/package.json apps/web/gmsdash/
COPY apps/web/ops/package.json apps/web/ops/
COPY apps/web/hr/package.json apps/web/hr/
COPY apps/web/mbia/package.json apps/web/mbia/
COPY apps/web/signal/package.json apps/web/signal/
COPY packages/admin-kit/package.json packages/admin-kit/
COPY packages/api-client/package.json packages/api-client/
COPY packages/auth/package.json packages/auth/
COPY packages/bookings-web/package.json packages/bookings-web/
COPY packages/cms-migrations/package.json packages/cms-migrations/
COPY packages/email-templates/package.json packages/email-templates/
COPY packages/gms/package.json packages/gms/
COPY packages/mutation-testing/package.json packages/mutation-testing/
COPY packages/pwa-kit/package.json packages/pwa-kit/
COPY packages/theme/package.json packages/theme/
COPY packages/tsconfig/package.json packages/tsconfig/
COPY packages/ui/package.json packages/ui/
RUN HUSKY=0 pnpm install --frozen-lockfile

ARG SENTRY_PROJECT=""
ARG NEXT_PUBLIC_RELEASE=""
ENV NEXT_PUBLIC_RELEASE=$NEXT_PUBLIC_RELEASE
ARG NEXT_PUBLIC_SENTRY_DSN=""
ARG NEXT_PUBLIC_SENTRY_ENVIRONMENT="production"
ENV SENTRY_PROJECT=$SENTRY_PROJECT
ENV NEXT_PUBLIC_SENTRY_DSN=$NEXT_PUBLIC_SENTRY_DSN
ENV NEXT_PUBLIC_SENTRY_ENVIRONMENT=$NEXT_PUBLIC_SENTRY_ENVIRONMENT
ENV NEXT_TELEMETRY_DISABLED=1
# Explicit application sources and workspace dependency closure.
COPY packages/api-client/ packages/api-client/
COPY packages/auth/ packages/auth/
COPY packages/cms-migrations/ packages/cms-migrations/
COPY packages/gms/ packages/gms/
COPY packages/tsconfig/ packages/tsconfig/
COPY packages/ui/ packages/ui/
COPY apps/web/cms/ apps/web/cms/
RUN pnpm --filter @barrelsgd/api-client build

FROM source AS builder
# Build-only placeholders; never copied into the runtime environment.
RUN --mount=type=secret,id=SENTRY_AUTH_TOKEN,env=SENTRY_AUTH_TOKEN PAYLOAD_SECRET=build-only-placeholder-not-for-runtime-use DATABASE_URL=postgresql://unused:unused@127.0.0.1:1/gms_cms pnpm exec turbo run build --filter=@barrelsgd/web-cms

# Package the canonical migration config dependencies, excluding the web UI.
FROM source AS migration-package
RUN pnpm --filter @barrelsgd/cms-migrations deploy --legacy --prod /migration-runtime

FROM runtime-base AS migrate
RUN apk add --no-cache postgresql-client
WORKDIR /app/apps/web/cms
ENV NODE_ENV=production
COPY --from=migration-package /migration-runtime/node_modules ./node_modules
# Payload loads the shared TypeScript configuration at migration time.
COPY --from=source /app/packages/tsconfig ./node_modules/@barrelsgd/tsconfig
# The editorial link helpers import the shared GMS catalogue (plain TypeScript).
COPY --from=source /app/packages/gms/package.json ./node_modules/@barrelsgd/gms/package.json
COPY --from=source /app/packages/gms/src ./node_modules/@barrelsgd/gms/src
COPY --from=source /app/apps/web/cms/package.json /app/apps/web/cms/tsconfig.json ./
COPY --from=source /app/apps/web/cms/src ./src
COPY --from=source /app/apps/web/cms/scripts ./scripts
# What scripts/import-signal.ts reads, so a server can run it once. Drop these three
# lines when Signal's stories are in the CMS (docs/web/cms-reference.md).
COPY apps/web/signal/content /app/apps/web/signal/content
COPY apps/web/signal/public/images /app/apps/web/signal/public/images
COPY apps/web/signal/src/lib/story-images.ts /app/apps/web/signal/src/lib/story-images.ts
USER node
CMD ["node", "scripts/migrate.mjs"]

FROM runtime-base AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
RUN addgroup --system --gid 1001 nodejs && adduser --system --uid 1001 nextjs
COPY --from=builder --chown=nextjs:nodejs /app/apps/web/cms/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/apps/web/cms/.next/static ./apps/web/cms/.next/static
RUN mkdir -p /app/media && chown nextjs:nodejs /app/media
USER nextjs
EXPOSE 3006
ENV PORT=3006
ENV HOSTNAME=0.0.0.0
CMD ["node", "apps/web/cms/server.js"]
