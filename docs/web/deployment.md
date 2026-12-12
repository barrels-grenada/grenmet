# Web App Deployment

**Status:** Active reference  
**Owner:** Barrels Grenada engineering  
**Last updated:** 2026-12-11

The full deployment pipeline (GitHub Actions, self-hosted runners, Docker Compose,
staging vs production) is documented in [`docs/deployment.md`](../deployment.md).
This document covers web-app-specific details only.

## Docker images

The image build publishes these under `ghcr.io/barrels-grenada/` (`GHCR_OWNER` in
`infra/docker/{staging,production}.env`). The list is `webImages` in
`scripts/ci/release-scope.mjs`:

| Target | Image name |
| --- | --- |
| Auth | `barrelsgd-web-auth` |
| GAA Admin | `barrelsgd-web-gaa-admin` |
| Barrels admin | `barrelsgd-web-admin` |
| CMS (Payload) | `barrelsgd-web-cms` |
| CMS migrations | `barrelsgd-web-cms-migrate` |
| Docs | `barrelsgd-web-docs` |
| Weather (gms) | `barrelsgd-web-gms` |
| Signal | `barrelsgd-web-signal` |
| MBIA | `barrelsgd-web-mbia` |
| Events | `barrelsgd-web-events` |
| CAP alert hub | `barrelsgd-web-cap` |
| GMS Dashboard | `barrelsgd-web-gmsdash` |
| Bookings | `barrelsgd-web-bookings` |
| Account | `barrelsgd-web-account` |

FastAPI is built separately as `ghcr.io/barrels-grenada/grenmet`. Every image is
built once on `dev` (tag `tree-<git tree>`) and the same digests are promoted to
staging and then production; nothing is rebuilt per environment
([pipeline overview](../deployment.md#pipeline-overview)). FastAPI prestart runs
domain migrations and seeds. Both environments use
`infra/docker/docker-compose.deploy.yml`. Deployment support does not by itself
mean an app is live; see the
[domain inventory](../deployment.md#canonical-app-domains).

The static sites (Barrels homepage, Babydoll, Elections, Commit) and the phone apps
in `apps/pwa` are not images: they deploy to Cloudflare Pages.

The consolidated CAP/HR/wxwatch/wxproducts/salesbus modules ship inside the
GAA Admin image as path-prefixed routes, not separate images. Image names must
be lowercase.

## Environment variables at deploy time

Secrets are injected as environment variables via GitHub Actions → runner →
`docker compose`. Each app's required variables are listed in
[`docs/env.md`](../env.md). Never hardcode secrets in Dockerfiles or compose files.

## Build validation before promoting

GitHub CI is the gate: lint, type checks, tests, image builds and container smoke
tests run on every pull request. Locally, check what you changed with
`pnpm verify:changed` (see the root `AGENTS.md`).
