# Docs, Signal and MBIA: move to Cloudflare Pages

**Status:** Active checklist  
**Owner:** Barrels Grenada engineering (DNS and Cloudflare changes: the owner)  
**Last updated:** 2026-12-23

ADR-0073 phase 1 ([#2658](https://github.com/barrels-grenada/grenmet/issues/2658)): the docs,
Signal and MBIA front ends leave Docker for Cloudflare Pages. All three are static exports
(`output: "export"`, no sign-in: owner decision, 30 Nov 2026). The repository side is done;
the Cloudflare dashboard and DNS steps below are the owner's.

**State, 23 Dec 2026:** the three staging projects exist, build from `staging` and serve
`docs`, `signal` and `mbia` on `staging.barrels.gd`. Still open on staging: the build
variables for Turnstile (all three), Sentry (all three) and PostHog (Signal), without which
a form or an error report cannot be tested there. The three production projects are **not
created yet**; each switch needs the owner's word. Nothing else in the repository is needed to deploy these sites. Like
`commit`, `elections` and the PWAs, Pages builds them from the Git integration (no GitHub
workflow deploys a static site), so the "deploy wired" part is the build settings below, which
the three apps already satisfy (checked with `CF_PAGES=1 CF_PAGES_BRANCH=staging`: each build
passes and picks the staging API).

## Staging projects (created)

Staging follows the rule of 18 Dec 2026 (#4360, `docs/ports.md`, "Hosted on Cloudflare Pages"):
one project per site, production branch `staging`, branch previews off, behind Cloudflare Access.
Build command, output directory, `NODE_VERSION=24` and watch paths are the same as in the table
below. Pushing `staging` then deploys to the project; the build picks `https://api.staging.barrels.gd`
because `CF_PAGES_BRANCH` is not `main`.

| Project | Custom domain | `NEXT_PUBLIC_SITE_URL` | `NEXT_PUBLIC_SENTRY_ENVIRONMENT` |
| --- | --- | --- | --- |
| `barrels-docs-staging` | `docs.staging.barrels.gd` | `https://docs.staging.barrels.gd` | `staging` |
| `barrels-signal-staging` | `signal.staging.barrels.gd` | `https://signal.staging.barrels.gd` | `staging` |
| `barrels-mbia-staging` | `mbia.staging.barrels.gd` | `https://mbia.staging.barrels.gd` | `staging` |

Other variables as in the build-variable table. The staging Access gate covers the hosts.
The API CORS list already names the three staging origins (`infra/docker/staging.env`). The
staging containers keep running (`rollback` profile) until the retirement change below.

## Pages projects

Create each from the Git integration on `barrels-grenada/grenmet` (the same way as `commit`,
`babydoll`, `barrels` and `elections`): production branch `main`, preview branch `dev`,
root directory the repository root, `NODE_VERSION=24` (the build scripts use
`import.meta.main`, Node 24.2 or later, and fail loudly on older Node).

| Project | Custom domain | Build command | Output directory |
| --- | --- | --- | --- |
| `barrels-docs` | `docs.barrels.gd` | `pnpm install --frozen-lockfile --filter '@barrelsgd/web-docs...' && pnpm --filter '@barrelsgd/web-docs^...' run --if-present build && pnpm --filter @barrelsgd/web-docs build` | `apps/web/docs/out` |
| `barrels-signal` | `signal.barrels.gd` | `pnpm install --frozen-lockfile --filter '@barrelsgd/web-signal...' && pnpm --filter '@barrelsgd/web-signal^...' run --if-present build && pnpm --filter @barrelsgd/web-signal build` | `apps/web/signal/out` |
| `barrels-mbia` | `mbia.barrels.gd` | `pnpm install --frozen-lockfile --filter '@barrelsgd/web-mbia...' && pnpm --filter '@barrelsgd/web-mbia^...' run --if-present build && pnpm --filter @barrelsgd/web-mbia build` | `apps/web/mbia/out` |

Watch paths for each: `apps/web/<app>/**`, `packages/ui/**`, `packages/api-client/**`,
`packages/tsconfig/**`, `packages/gms/**` (Docs imports its styles), `scripts/ops/csp-report-headers.mjs`,
`pnpm-lock.yaml`, `package.json`, `pnpm-workspace.yaml`. Set `SKIP_DEPENDENCY_INSTALL=1`, so Pages
does not install the whole workspace before the build command does.

Build variables (production and preview; the API address is not a variable: the build picks
it from the branch, `CF_PAGES_BRANCH=main` is `https://api.barrels.gd`, every other branch is
`https://api.staging.barrels.gd`):

| Variable | docs | signal | mbia |
| --- | --- | --- | --- |
| `NEXT_PUBLIC_SITE_URL` | `https://docs.barrels.gd` | `https://signal.barrels.gd` | `https://mbia.barrels.gd` |
| `NEXT_PUBLIC_SENTRY_DSN` | the app's DSN | the app's DSN | the app's DSN |
| `NEXT_PUBLIC_SENTRY_ENVIRONMENT` | `production` / `preview` | `production` / `preview` | `production` / `preview` |
| `NEXT_PUBLIC_TURNSTILE_SITE_KEY` | yes | yes | yes |
| `NEXT_PUBLIC_POSTHOG_KEY`, `NEXT_PUBLIC_POSTHOG_HOST` | no | yes (consent-gated analytics) | no |
| `NEXT_PUBLIC_RELEASE` | optional | optional | optional |
| `SENTRY_PROJECT` | the app's project | the app's project | the app's project |
| `SENTRY_AUTH_TOKEN` (secret) | optional, source-map upload | optional | optional |

Details per site: `docs/deployment.md` ("Docs static export", "Signal static export",
"MBIA static export").

## What each site lost

- **docs:** sign-in (already removed in #2190). Feedback form posts from the browser to the API.
- **signal:** sign-in and the account button; `/api/subscribe` proxy (the form posts to the API
  from the browser); server Sentry.
- **mbia:** sign-in and the account button; `/api/contact` proxy (the form posts to the API from
  the browser, the API sees the visitor's address); the server-fetched flight board (the
  browser fetches it after load, the prerendered page shows the labelled sample board first);
  `TRUSTED_WEB_SECRET` / `VISITOR_IP_PROXY_HOPS` for this site; server Sentry.

## Cutover, per site (one at a time, docs first)

1. Create the Pages project with the settings above. Open the `<project>.pages.dev` build.
   Confirm: pages render, `/runtime-env.js` loads (Signal and MBIA only; the Docs export must not
   ship it), headers (`curl -sI`), the form posts
   from the custom domain only (`*.pages.dev` is not on the API CORS list, so a preview cannot
   submit a form).
2. Add the custom domain in Pages (project, Custom domains, Set up a custom domain). Pages
   creates a CNAME for `<site>.barrels.gd`, which overrides the wildcard record that points at
   the droplet. Leave the wildcard and the Traefik host rule: the container is the rollback.
3. Check the live host: a page, `/robots.txt`, `/sitemap.xml`, the form (on the staging host
   first).
4. Run one release with the containers still defined. They are behind the `rollback` compose
   profile (`infra/docker/docker-compose.deploy.yml`) and run only while `COMPOSE_PROFILES`
   lists `rollback` (`infra/docker/production.env`, `infra/docker/staging.env`).
5. Only after all three sites (Docs, Signal and MBIA) have finished steps 1 to 4, with each DNS
   record pointing at Pages and each live host checked, retire the three services in one change.
   Staging shares that change: the staging deploy runs the same `up --remove-orphans` path
   (`scripts/production/core.sh`), so merging it removes the staging containers of the three
   services too, and the staging hosts stop serving. Before it merges, either cut each staging
   host over to a staging Pages project (steps 1 to 4), or retire the staging hosts' DNS and
   Traefik routes first, as a separate step. Until one of these is true, keep the three services
   and their image builds.
   Retiring them earlier makes the next deploy remove the containers of a site that has not cut
   over yet (`--remove-orphans`, `scripts/production/core.sh`), and the release-scope check does
   not catch it because the services leave the registry in the same change. In this order: remove
   them from `appServices` in `scripts/ci/release-scope.mjs` (the release check,
   `check-release-scope.mjs --compose`, otherwise fails with "Required core service missing from
   deployment" once they leave the rendered Compose model), from `infra/docker/docker-compose.deploy.yml`
   and from the `.github` image-build matrix, and delete the unused secrets
   (`DOCS_SSO_CLIENT_SECRET`, `SIGNAL_SSO_CLIENT_SECRET`, `MBIA_SSO_CLIENT_SECRET`). Until that
   change has merged, keep `rollback` in `COMPOSE_PROFILES`: removing it alone drops the three
   services from the model and blocks every production deploy at the release check.

## Rollback

Delete the site's CNAME (DNS, Records), then remove the custom domain in the Pages project.
The wildcard record answers again and points at the droplet; there is no record to create. While `rollback` is in `COMPOSE_PROFILES` the
container still serves the same `out/`. If it was already stopped, add `rollback` back and
redeploy (run the Deploy workflow, or on the host `docker compose --env-file <env>.env --env-file runtime/.env.local -f docker-compose.deploy.yml -p <project> --profile rollback up -d web-<app>`, the invocation at the top of the Compose file).
