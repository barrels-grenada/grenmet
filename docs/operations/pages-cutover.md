# Docs, Signal and MBIA: move to Cloudflare Pages

**Status:** Active checklist  
**Owner:** Barrels Grenada engineering (DNS and Cloudflare changes: the owner)  
**Last updated:** 2026-12-29

ADR-0073 phase 1 ([#2658](https://github.com/barrels-grenada/grenmet/issues/2658)): the docs,
Signal and MBIA front ends leave Docker for Cloudflare Pages. All three are static exports
(`output: "export"`, no sign-in: owner decision, 30 Nov 2026). The Cloudflare and DNS steps
below need the owner's approval.

| Site | Staging | Production | Left to do |
| --- | --- | --- | --- |
| Signal | on Pages | on Pages since 27 Dec 2026 | one real newsletter sign-up (step 3) |
| MBIA | on Pages | on Pages since 27 Dec 2026 | one real contact message (step 3) |
| Docs | on Pages | on Pages since 28 Dec 2026 | one real feedback answer (step 3) |

**Next action:** one real message per form (step 3). The three containers are retired (step 5): staging
loses them with the first deploy of that change, production with the release that carries it.

**State, 28 Dec 2026:** the three staging projects exist, build `staging`, and serve
`docs.staging`, `signal.staging` and `mbia.staging` behind Cloudflare Access.
`signal.barrels.gd` and `mbia.barrels.gd` moved to `barrels-signal` and `barrels-mbia` on
27 Dec 2026 (v1.30.0), and `docs.barrels.gd` to `barrels-docs` on 28 Dec 2026 (v1.31.0). Before,
the `*.barrels.gd` wildcard served all three from their containers. The staging projects have only `NEXT_PUBLIC_SITE_URL`, `NODE_VERSION` and
`SKIP_DEPENDENCY_INSTALL`: without `NEXT_PUBLIC_TURNSTILE_SITE_KEY` their forms send no bot
check token, so the API refuses them wherever its check is on, and without the Sentry
variables they report no errors.

Checked on 27 Dec 2026 with the production settings below, comparing `wrangler pages dev`
with the container's own server: all 906 addresses in the three exports give the same page
or a redirect to it, the three forms post to `https://api.barrels.gd` from the site's own origin with a bot check
token, and the pages log no script or policy error. The API and the bot check were stand-ins,
so step 3 below still sends one real message per form.

Checked on the three live sites after the switch: every sitemap address, `/robots.txt`,
`/sitemap.xml` and an unknown address give the same status and title as the container did, the
headers come from Pages, the bot check loads on each form, and `/hurricane-plan` on Docs leads to
the GMS sign-in. Not done yet: one real newsletter sign-up, contact message and feedback answer.

## Staging projects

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

The three projects, their Access applications and their DNS records are in place. Still to
set on each: `NEXT_PUBLIC_ENVIRONMENT=staging`, `NEXT_PUBLIC_SENTRY_ENVIRONMENT=staging` (without it
errors are reported as `development`), the staging Sentry address
(`SENTRY_DSN_STAGING`), `SENTRY_PROJECT=grenmet-staging` and the staging Turnstile key; no PostHog key.
`NODE_VERSION` and `SKIP_DEPENDENCY_INSTALL` are as in production. The API CORS list already
names the three staging origins (`infra/docker/staging.env`). The staging containers went
with the retirement change below.

## Pages projects

The three projects exist, and the rows below are their record. They were created from the Git
integration on `barrels-grenada/grenmet` (the same way as `commit`,
`babydoll`, `barrels` and `elections`): production branch `main`, branch previews off,
root directory the repository root, `NODE_VERSION=24` (the build scripts use
`import.meta.main`, Node 24.2 or later, and fail loudly on older Node).

| Project | Custom domain | Build command | Output directory |
| --- | --- | --- | --- |
| `barrels-docs` | `docs.barrels.gd` | `pnpm install --frozen-lockfile --filter '@barrelsgd/web-docs...' && pnpm --filter '@barrelsgd/web-docs^...' run --if-present build && pnpm --filter @barrelsgd/web-docs build` | `apps/web/docs/out` |
| `barrels-signal` | `signal.barrels.gd` | `pnpm install --frozen-lockfile --filter '@barrelsgd/web-signal...' && pnpm --filter '@barrelsgd/web-signal^...' run --if-present build && pnpm --filter @barrelsgd/web-signal build` | `apps/web/signal/out` |
| `barrels-mbia` | `mbia.barrels.gd` | `pnpm install --frozen-lockfile --filter '@barrelsgd/web-mbia...' && pnpm --filter '@barrelsgd/web-mbia^...' run --if-present build && pnpm --filter @barrelsgd/web-mbia build` | `apps/web/mbia/out` |

Watch paths for each, as on the staging projects: `apps/web/<app>/**`, `packages/**`,
`scripts/ops/csp-report-headers.mjs`, `pnpm-lock.yaml`, `package.json`, `pnpm-workspace.yaml`.

Build variables (the API address is not a variable: the build picks
it from the branch, `CF_PAGES_BRANCH=main` is `https://api.barrels.gd`, every other branch is
`https://api.staging.barrels.gd`):

| Variable | docs | signal | mbia |
| --- | --- | --- | --- |
| `NEXT_PUBLIC_SITE_URL` | `https://docs.barrels.gd` | `https://signal.barrels.gd` | `https://mbia.barrels.gd` |
| `NEXT_PUBLIC_SENTRY_DSN` | shared production address | the same | the same |
| `NEXT_PUBLIC_SENTRY_ENVIRONMENT` | `production` | `production` | `production` |
| `NEXT_PUBLIC_ENVIRONMENT` | `production` | `production` | `production` |
| `SKIP_DEPENDENCY_INSTALL` | `1` | `1` | `1` |
| `NEXT_PUBLIC_TURNSTILE_SITE_KEY` | yes | yes | yes |
| `NEXT_PUBLIC_POSTHOG_KEY`, `NEXT_PUBLIC_POSTHOG_HOST` | no | yes (consent-gated analytics) | no |
| `NEXT_PUBLIC_RELEASE` | optional | optional | optional |
| `SENTRY_PROJECT` | `grenmet-production` | `grenmet-production` | `grenmet-production` |
| `SENTRY_AUTH_TOKEN` (secret, Production environment only) | optional, source-map upload | optional | optional |

Signal also has `SIGNAL_CMS_URL`, unset today; set it only as `docs/deployment.md`
describes.

The values are public and already on the live sites: open `https://signal.barrels.gd/runtime-env.js`
and copy the Sentry address, the Turnstile key and the PostHog key (all three sites use the same
Sentry address and Turnstile key). Copy them before the switch. `NEXT_PUBLIC_POSTHOG_HOST` is
empty there on 27 Dec 2026, which means PostHog's US host; set it only if the live value changes.
Branch previews stay off: they would publish any branch at an open address.
`main` and `staging` accept only pull requests with passing required checks, and no direct or
forced push (`infra/github/rulesets.json`). A droplet deploy also needs a published release and the
owner's approval. A Pages site does not wait for those: a merge to `main` publishes it.

Details per site: `docs/deployment.md` ("Docs static export", "Signal static export",
"MBIA static export").

## What each site lost

- **docs:** sign-in (already removed in #2190). Feedback form posts from the browser to the API.
- **signal:** sign-in and the account button; `/api/subscribe` proxy (the form posts to the API
  from the browser); server Sentry.
- **mbia:** sign-in and the account button; `/api/contact` proxy (the form posts to the API from
  the browser, the API sees the visitor's address); the server-fetched flight board (the
  browser fetches it after load, the prerendered page links to the airlines);
  `TRUSTED_WEB_SECRET` / `VISITOR_IP_PROXY_HOPS` for this site; server Sentry.

What the switch itself changes:

- **Old Docs addresses start to work.** `/hurricane-plan` and the other moved GAA and GMS
  documents answered 404, because the container does not read `_redirects`. On Pages they
  redirect to the GMS portal (sign-in needed).
- **`/page/` and `/page.html` redirect to `/page`** (308). The container answers 200 for all three.
- **`X-Frame-Options` becomes `DENY`** (Traefik sends `SAMEORIGIN`). No page of the three
  frames another.
- **`/api/health` has no JSON content type.** The body is the same.
- **A merge to `main` publishes these sites by itself,** next to the deploy workflow and not
  after it. The deploy's automatic rollback does not touch them: roll a site back in its Pages
  project (Deployments, "Rollback to this deployment"). The deploy's smoke test still reads the
  three home pages, so a broken Pages site fails a production deploy. With
  `AUTO_ROLLBACK_ENABLED` on, that failure can roll the droplet back, which does not repair the
  site: roll the Pages project back first, then run the deploy again. The droplet's rollback can
  also stop and wait for a person, for example at a contract migration
  ([release runbook](release-runbook.md#automatic-rollback)).

## Cutover, per site (one at a time)

All three sites have done steps 1 to 3, except the real form message.

**Condition for Docs:** `apps/web/docs/public/_headers` on `main` has
`Cross-Origin-Opener-Policy`. The live projects build `main`, so before the release that carries
that line, the switch would have dropped a header visitors got. Signal and MBIA had it already and
went first; v1.31.0 carried it for Docs.

1. Create the Pages project with the settings above and wait for its first build of `main`.
   Open the `<project>.pages.dev` build. Confirm: pages render, `/runtime-env.js` names
   `https://api.barrels.gd` (Signal and MBIA only; the Docs export must not ship it), and
   `curl -sI` shows every header of the site's `public/_headers`, `cross-origin-opener-policy`
   included. Forms work from the custom domain only (`*.pages.dev` is not on the API CORS list).
2. Write down the DNS record that serves the host now (type, target, proxy status), or that there
   is none and the proxied `*.barrels.gd` wildcard serves it. Keep that note private, because it shows the origin address.
   Copy the exact `pages.dev` address from the project: the names are shared by all Cloudflare
   customers, so it can differ from the project name. Then, in this order: add the custom domain to the Pages
   project, and point the host at Pages with a proxied `CNAME` to that address. The
   dashboard does both in one step; the API adds only the domain. A `CNAME` made before the
   domain is on the project answers 522. Through the API, ask Pages to check the domain again right
   after the `CNAME` (one `PATCH` on the project's domain): it checks before the record exists and
   then waits. Signal and Docs both answered 522 for about a minute, Docs even with the `PATCH` three
   seconds after the record, so choose a quiet hour. Send it once; a repeat can report
   `error` for a moment while the site is fine. The edge allowlist already admits the three hosts.
3. Wait until the domain reads "Active", then check the live host: the home page and one inner
   page, `/robots.txt`, `/sitemap.xml`, one real form message (Docs: "Was this page helpful?";
   Signal: newsletter sign-up; MBIA: contact form), and for Docs that `/hurricane-plan`
   redirects. The answer comes from Pages when `x-frame-options` is `DENY`. Start the next site
   only after this one passes.
4. Run one release with the containers still defined, as the quick way back.
5. Retire the three services in one change, once all three sites have finished steps 1 to 4. It
   removes them from `infra/docker/docker-compose.deploy.yml`, marks them `hosting: "pages"` in
   `scripts/ci/release-scope.mjs` and deletes their Dockerfiles, so no image is built, promoted
   or deployed. The next deploy of each environment removes the containers
   (`up --remove-orphans`, `scripts/production/core.sh`): staging first, then production with the
   release. Nothing is removed by hand. Their tests and coverage floors keep running, and a
   production rollback to a release from before this change still finds their images.
6. Afterwards the owner can delete the unused secrets (`DOCS_SSO_CLIENT_SECRET`,
   `SIGNAL_SSO_CLIENT_SECRET`, `MBIA_SSO_CLIENT_SECRET`), together with their lines in
   `deploy.yml`, `render-env.py`, the API's app registry and
   `scripts/ci/environment-settings.json`, and the three image names in
   `build-web-images.yml`. Nothing depends on that being done soon.

## Rollback

**A bad page or build:** open the Pages project, Deployments, "Rollback to this deployment" on the
last good one. This is the usual way back, takes no release and touches no DNS record.

**Pages itself fails for longer than a release takes:** the containers must come back first. Do
not delete the DNS record before they run: the wildcard would then lead to a server that has no
such site.

1. **Bring the containers back** with a release that reverts the retirement change (step 5). For
   an emergency, a Deploy run of the last release that still had them also works, but it takes the
   API and every other app on the server back too: read "Rollback / redeploy" in the
   [release runbook](release-runbook.md#rollback--redeploy) first.
2. **Check on the host** that they are healthy
   (`docker ps -a --filter label=com.docker.compose.service=web-<app>`) and that
   `curl -sSI --resolve <host>:443:127.0.0.1 https://<host>/` answers 200. Expect a certificate
   error when the old certificate has expired. This command has not been tried on the server yet.
3. **Delete the site's `CNAME`** and leave the proxied `*.barrels.gd` wildcard alone; it served all
   three hosts before. Never make the record DNS-only: that shows the origin address, and the
   origin firewall drops the visitors.
4. **Remove the custom domain** from the Pages project straight after. This is
   [Cloudflare's order](https://developers.cloudflare.com/pages/configuration/custom-domains/#delete-a-custom-domain):
   record first, then domain. Never delete a project while a record still points at it.
5. **Check the host:** `x-frame-options: SAMEORIGIN` means the container answers. Traefik can
   get a new certificate only once the DNS points at the server, so with an expired one the host
   answers 526 until then. Traefik looks once a day and when it starts; restarting the proxy
   container asks at once, with a short interruption for every site on the server.

This way back has not been tried on a live host. Moving to Pages again later gives errors until
the domain reads "Active".
