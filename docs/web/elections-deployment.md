# Elections Grenada deployment

**Status:** Active reference  
**Owner:** Barrels Grenada engineering  
**Last updated:** 2026-12-27

Elections Grenada is a static export (`output: "export"`) served by Cloudflare
Pages at `elections.barrels.gd` since the cutover of 15 to 16 November 2026. The
Vercel project below is the legacy host, kept only until the
[exit plan](../operations/vercel-exit-plan.md) deletes it.

## Cloudflare Pages (static export)

| Setting | Value |
| --- | --- |
| Repository | `barrels-grenada/grenmet` |
| Root directory | repository root |
| Build command | `pnpm install --frozen-lockfile --filter '@barrelsgd/web-elections...' && pnpm --filter '@barrelsgd/web-elections^...' run --if-present build && pnpm --filter @barrelsgd/web-elections build` |
| Build output directory | `apps/web/elections/out` |
| `NODE_VERSION` | `24` |
| Build variables | `NEXT_PUBLIC_SITE_URL=https://elections.barrels.gd`, `NEXT_PUBLIC_SENTRY_DSN`, `NEXT_PUBLIC_SENTRY_ENVIRONMENT`, `SENTRY_PROJECT` (the same values the Vercel project used) |

`pnpm build` runs the data check, `next build`, then `scripts/pages-headers.mjs`,
which adds the Sentry report endpoint to `out/_headers` when a DSN is set.
`public/_headers` and `public/_redirects` are copied into `out/` by Next.js; Pages
serves them (the `/since-2022` redirect and the security headers). Pages has no
health route, so none is checked.

Today's date (the masthead, the homepage and 2026 headlines, the timeline's today
marker) is worked out in the browser, so a static export never shows a stale
date and needs no rebuild schedule. See `src/lib/browser-today.ts`.

## Project settings (legacy Vercel project)

| Setting | Value |
| --- | --- |
| Repository | `barrels-grenada/grenmet` |
| Project name | `elections-grenada` |
| Root directory | `apps/web/elections` |
| Framework | Next.js |
| Node.js | 24.x |
| Include source files outside the Root Directory | Enabled (shared workspace packages) |
| Install command | `pnpm install --frozen-lockfile` |
| Build command | `pnpm build` |
| Output directory | Next.js default |

The app's `vercel.json` keeps build/install settings with its code. Enable
`ENABLE_EXPERIMENTAL_COREPACK=1` in both Preview and Production so Vercel honors
the root `package.json` package-manager pin instead of guessing from the lockfile.
Do not install a different pnpm major to make deployment pass.

Since 13 Nov 2026 the Git integration of this Vercel project is disconnected
(owner; the same for the Barrels homepage and Babydoll), so pull requests get no
Vercel checks. The site is leaving Vercel:
[exit plan](../operations/vercel-exit-plan.md). The next paragraph applies only if
Git is connected again.

Select the production branch deliberately when connecting Git. The repository's
existing promotion flow is `dev → staging → main`; use `main` for automatic
production deployment and other branches for previews. An explicitly authorized
manual production deployment can publish a reviewed commit before its promotion.
Vercel publishing is independent of the Docker release workflow.

## No sign-in

Elections has no Barrels sign-in (removed 2026-10-27, owner decision). It sets
no cookies and keeps no server-side session, so no authentication variables
(`AUTH_*`, `ELECTIONS_SESSION_COOKIE_NAME`) are needed in the Pages project.

## Data and services

The app reads checked-in JSON and generated files. Commit `src/data/source/`,
`src/data/derived/`, `scripts/history/` and the public CSV exports together.
`pnpm build` checks data fingerprints before building. Production does not need
Python, a database, Redis, FastAPI, or the original research downloads.
See the [data editing guide](../../apps/web/elections/src/data/README.md).

Elections-only source changes do not select Docker image builds. Its package
manifest still selects the Node images because their install layers copy all
workspace manifests. Shared packages and lockfiles retain the existing checks.

## Error reporting

**Not switched on yet:** the Pages project has no DSN (read 27 Dec 2026), so no error
reaches Sentry. To switch it on, the owner:

1. adds `NEXT_PUBLIC_SENTRY_DSN` to the production build variables of the Pages project
   `elections-site`, with the value that `SENTRY_DSN_PRODUCTION` holds (the shared
   `grenmet-production` project, accepted by the owner; `elections-site-staging` takes
   `SENTRY_DSN_STAGING`);
2. rebuilds the site and confirms that one test error arrives;
3. sets the Elections Sentry `status` to `configured` in
   `packages/ui/src/lib/service-catalogue.json`.

The build works out the environment and release from the branch and commit that Pages
builds (`scripts/sentry-build-env.mjs`), so nothing else is required. Build variables:

| Variable | Purpose |
| --- | --- |
| `SENTRY_PROJECT` | Sentry project slug, only for source maps |
| `SENTRY_AUTH_TOKEN` | Build-time source-map upload credential, if enabled |
| `NEXT_PUBLIC_SENTRY_DSN` | Public ingestion DSN; the one variable that switches error reporting on |
| `NEXT_PUBLIC_SENTRY_ENVIRONMENT` | Optional; otherwise `production` for `main`, `staging` for `staging` and `preview` for any other branch |
| `NEXT_PUBLIC_SITE_URL` | `https://elections.barrels.gd` in production; the absolute base for share-preview links (`metadataBase`). Without it previews point at `http://localhost:3007`. |

The Sentry organization is `grenmet`, matching the repository configuration.
Without a DSN the site can run but error reporting is not active. Do not copy
backend credentials or other apps' environment files into this project.

## Domain and verification

`elections.barrels.gd` is a custom domain of the Cloudflare Pages project; its
`elections` DNS record points at Pages and overrides the DigitalOcean wildcard.
To verify a deployment:

1. Check `/`, `/2026`, `/results`, `/sources`, `/atlas-data.json` and a CSV
   download on the preview, then on production.
2. Record the deployed commit, preview/production URLs and verification result.

No changes to the DigitalOcean Compose services or release image inventory are
needed. Rollbacks use the Elections project's previous Cloudflare Pages deployment.

Legacy Vercel references: [Vercel monorepos](https://vercel.com/docs/monorepos),
[Corepack build configuration](https://vercel.com/docs/builds/configure-a-build).
