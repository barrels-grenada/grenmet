# ADR-0073: Web front ends on Cloudflare; Docker only for essential services

## Status

Accepted 4 December 2026 by the owner. Amends ADR-0036 (hosting split): rule 2
no longer puts every Next.js app that signs people in on the droplets. Leaves
ADR-0054 (the CAP desk stays on its own host on the droplets) and ADR-0061
(browser-only sign-in) unchanged; this ADR builds on ADR-0061. Amended 10 Dec and 20 Dec
2026 together with
[ADR-0083](0083-cloudflare-configuration-as-code.md). Progress per phase is in
the phase sections below.

Owner decisions, 4 December 2026:

- Do not upgrade the droplets.
- "let us only use docker … for required stuff. overall, trying to reduce my
  monthly bills."
- Workers Paid ($5 a month) is approved.

## Context

Measured on 4 December 2026 with `docker stats`:

| Group | Production | Staging |
| --- | --- | --- |
| 13 web app containers (`web-*` in `infra/docker/docker-compose.deploy.yml`) | about 1.2 GB | about 1.3 GB |
| Essentials: api, worker, nhc-worker, db, redis, proxy, socket-proxy | about 0.95 GB | about 0.95 GB |
| Droplet memory | 3.8 GB, about 1 GB free, swap in use | same |

The web apps use more memory than the services that hold the data. Each new
app adds another Node process to a droplet that is already swapping. The two
ways out are a bigger droplet (rejected: it raises the bill) or moving the
front ends off the droplets. The DNS and static sites are already on
Cloudflare (ADR-0036 amendment, 27 Oct 2026).

## Decision

1. **Static sites go to Cloudflare Pages** (free tier).
2. **Next.js apps go to Cloudflare Workers** through `@opennextjs/cloudflare`,
   on the Workers Paid plan ($5 a month).
3. **Docker on DigitalOcean is kept only for essential services:** api, worker,
   nhc-worker, Postgres, Redis, Traefik (with its socket proxy), Payload CMS
   (`web-cms`, `cms-migrate`), the CAP desk (`web-cap`, ADR-0054) and, since
   the 10 Dec 2026 amendment and the owner's 11 Dec 2026 decision, the public
   weather hosts (`web-gms`, `weather.barrels.gd`). The CAP desk is
   safety-critical; it may move later only by a separate decision.
4. **Auth moves last**, after every other app is proven on Workers.
5. Backend logic stays in FastAPI. A Worker may only validate, proxy to the API
   or render, the same rule as Next.js route handlers today.

### Phases

| Phase | Scope | Exit check |
| --- | --- | --- |
| 0 | Memory limits (`mem_limit`/`deploy.resources`) and measurement on every container | Every service has a limit; a `docker stats` baseline is recorded in `docs/infrastructure.md` |
| 1 | docs, signal and mbia to Pages (#2182) | Sites served from Pages; compose services disabled |
| 2 | Events pilot on Workers | Events works on Next 16 through OpenNext; if the pilot fails, stop after phase 1 and record why |
| 3 | gms (staff pages only; the weather hosts stay on Docker, owner decision 11 Dec 2026), gmsdash and gaa-admin | Same checks as the pilot |
| 4 | account, admin and bookings | Same checks; admin keeps its Cloudflare Access rule |
| 5 | auth | Sign-in, single sign-on handoff and step-up work from Workers |

### How the apps work on Workers

- **`runtime-env.js`:** today one image serves every environment and reads
  public settings at run time (#1019). On Workers each environment is its own
  Worker with its own `vars` in `wrangler.jsonc`; the `runtime-env.js` route
  reads them from the Worker environment instead of `process.env` in the
  container. Public values only; nothing secret goes into it.
- **CSP and security headers:** each app's `src/proxy.ts` (Next.js middleware)
  sets the CSP with a per-request nonce; OpenNext runs middleware on Workers,
  so this carries over. Static headers for Pages sites go in `_headers`. The
  pilot checks the headers with the existing header tests and a live `curl`.
- **Sentry:** server-side reporting uses `@sentry/cloudflare` (or the Next.js
  SDK's edge build where it works on OpenNext); the browser SDK is unchanged.
  Releases keep the `SENTRY_RELEASE` naming. No personal data (ADR-0037).
- **API calls:** server code calls the public API host
  (`api.<domain>`) over HTTPS through Cloudflare, not the Docker network.
  Calls that used internal hostnames move to the public host; secrets a Worker
  needs (for example a server-to-server token) are Worker secrets set by the
  owner, never committed.

### Phase 2 pilot result (9 December 2026, #2652)

Events builds and runs on workerd with `@opennextjs/cloudflare` 1.20.20 and
`wrangler` 4.168.0 on Next 16.4.6. No hard blocker was found. Checked locally
with `wrangler dev`: home, calendar, event page, missing event (404), sign-in
redirect, the single sign-on start, `runtime-env.js` from Worker vars, the CSP
header and Sentry delivery. Findings:

- The Worker is about 5.0 MB gzipped, so it needs Workers Paid (limit 10 MB).
- OpenNext 1.20.x omits the chunks that only `instrumentation.js` uses; the
  app's build script copies them (runbook, Files).
- `@sentry/nextjs` loads and sends events inside workerd; `@sentry/cloudflare`
  was not needed. No automatic spans without Node's diagnostics channel.
- `src/proxy.ts` runs as OpenNext's experimental Node.js middleware.
- Not yet verified at the pilot: signed-in flows, deployed behaviour, the
  origin gate for Worker calls to the API, and edge caching of public pages.
  Since then `deploy-events-workers.yml` deploys the staging Worker when
  `staging` moves (first successful run 10 Dec 2026); production traffic stays
  on Docker until the owner cuts over. Runbook:
  `docs/operations/events-on-workers.md`.

### Phase 3, gms (9 December 2026, #2653)

gms builds for Workers like Events. Differences: no sign-in; the CMS is
reached on its public host (Payload stays on Docker); image optimisation is
off in the Workers build. `deploy-gms-workers.yml` deploys the staging Worker
when `staging` moves (first successful run 10 Dec 2026). The owner decided on
11 Dec 2026 that `weather.barrels.gd` and the other weather hosts stay on
Docker (#3636); only the staff pages may move. Runbook:
`docs/operations/gms-on-workers.md`.

### Phase 3, gmsdash (9 December 2026, #2653)

gmsdash builds for Workers with the same config as Events (`wrangler.jsonc`,
`open-next.config.ts`, build script, Sentry flush). Checked locally with
`wrangler dev`: health, `/runtime-env.js` from Worker vars, the CSP header and
the sign-in redirect. `deploy-gmsdash-workers.yml` deploys the staging Worker
when `staging` moves (first successful run 10 Dec 2026); Docker still serves
production traffic until the owner cuts over. Runbook:
`docs/operations/gmsdash-on-workers.md`.

### Phase 3, gaa-admin (10 December 2026, #2653)

gaa-admin builds for Workers like gmsdash (`wrangler.jsonc`, `open-next.config.ts`,
build script that also copies the MapLibre worker, Sentry flush, baseline
security headers in `next.config.ts` and `public/_headers`, visitor address from
`CF-Connecting-IP`). `deploy-gaa-admin-workers.yml` (added 11 Dec 2026)
deploys the staging Worker when `staging` moves (first successful run 11 Dec
2026); Docker still serves traffic until the owner cuts over.
Runbook: `docs/operations/gaa-admin-on-workers.md`.

### Phase 4, account (9 December 2026, #2654)

account builds for Workers like Events. Workers observability is off (an
invitation token travels in the sign-in `returnTo` query).
`deploy-account-workers.yml` deploys the staging Worker when `staging` moves
(first successful run 10 Dec 2026); Docker still serves production traffic
until the owner cuts over. Runbook: `docs/operations/account-on-workers.md`.

### Phase 4, bookings (9 December 2026, #2654)

bookings builds for Workers like Events. Differences: Workers observability is
off (private booking links carry a token in the path, and Traefik turns access
logs off for them). `deploy-bookings-workers.yml` deploys the staging Worker
when `staging` moves (first successful run 10 Dec 2026); Docker still serves
production traffic until the owner cuts over. Runbook:
`docs/operations/bookings-on-workers.md`.

### Phase 4, admin (11 December 2026, #2654)

admin builds for Workers like account. Workers observability is off (staff
pages and redirects carry user ids, emails and organisation ids in paths and
queries). Additive and off: the deploy workflow (`deploy-admin-workers.yml`)
is a separate owner-merge change. The Cloudflare Access
application for the admin hosts is created before any domain is attached.
Runbook: `docs/operations/admin-on-workers.md`.

### Rollback

Each moved app keeps its compose service for one release, disabled by a
Compose profile (for example `profiles: ["legacy-web"]`). Rollback is: point
the hostname back at the droplet (DNS or Custom Domain removal) and start the
profile. After one clean release the service is removed in a follow-up PR.

### Owner steps

- Create the Cloudflare API token (Workers and Pages edit scope) and store it
  as a GitHub Actions secret.
- Add DNS records and Workers Custom Domains for each moved host.
- Carry Cloudflare Access rules (admin, and the staging gate, now one Access application over `*.staging.barrels.gd`) over to
  the new hosts.
- Approve adding `@opennextjs/cloudflare` and `wrangler` to the
  `pnpm-workspace.yaml` catalog.
- Owner-merge the `.github` workflow changes that deploy to Pages and Workers.

## Cost

Workers Paid: $5 a month for the account, covering all Workers. Pages stays on
the free tier. No droplet upgrade.

## Bill reduction

The goal is a lower monthly bill, not only less swapping. Once phase 4 is done
the droplets run only the essentials (about 1 GB measured). Follow-up question,
filed as its own issue: can the staging droplet be downsized after phase 4,
and what does that save against the $5 a month added here? Production is
sized separately and not changed by this ADR.

## Consequences

- Droplet memory drops by roughly 1.2 GB on production and 1.3 GB on staging
  once phase 4 is done, ending swap use without an upgrade.
- Deploys for front ends no longer need an image build and a droplet rollout;
  they need a Cloudflare deploy, which `.github` workflows must learn.
- OpenNext adds a dependency on an adapter that may lag Next.js releases; the
  phase 2 pilot is the gate, and a failure stops the move at phase 1.
- Apps that sign in now run outside the droplets; sessions and data still live
  in the API on the droplets (ADR-0061 principle).
- The CAP desk and Payload CMS stay on Docker until a separate decision.

## Amendment, 10 Dec 2026

Refs #2697; configuration method in [ADR-0083](0083-cloudflare-configuration-as-code.md).

- **Object storage and backups** move from DigitalOcean Spaces to R2, after a
  processing notice to GAA and GMS (ADR-0033). Spaces is kept 30 days after
  the move, then cancelled. CMS media moves to R2 later.
- **Sizing.** After ADR-0073 phase 4, staging is rebuilt on a 2 GB droplet. This answers and supersedes the follow-up question in [Bill reduction](#bill-reduction). Production
  stays at 4 GB until measured headroom is at least 40% across a deploy.
- **Cutovers and rollbacks** are infrastructure-as-code PRs: changing a host's
  target is the cutover and reverting the PR is the rollback.
- **Explicitly not moving:** api, worker, nhc-worker, Postgres, Redis, the CAP
  desk, the weather hosts and Traefik. No D1, KV, Queues or Hyperdrive for
  domain data.
- **Payload CMS on Workers** needs its own decision.

## Amendment, 20 Dec 2026

The owner asked for the best split between DigitalOcean and Cloudflare for
speed, cost and growth. A review of this repository and current Cloudflare
guidance confirmed the split above; nothing moves back. Recorded here:

- **Rule of thumb.** Cloudflare takes everything a visitor touches and
  everything that holds no data: front ends, static sites, sign-in gates, cache,
  DNS and object storage. DigitalOcean keeps the API, its workers, Postgres and
  Redis, next to each other.
- **Rejected for now, with reasons:**
  - FastAPI on Cloudflare Containers: an always-on 1 GiB container costs about
    the same as the whole droplet and still needs a Worker and Durable Object in
    front. Revisit only if the API needs to scale out.
  - Workers reading Postgres through Hyperdrive: every read goes through the
    API so permission checks stay in one place (decision 5 above).
  - A Cloudflare Tunnel in front of Traefik (ADR-0083 slice 10): ports 80 and
    443 already accept only Cloudflare's ranges, verified from outside on
    6 Dec 2026, and the origin-gate header covers other Cloudflare accounts.
    Stays optional.
  - Rewriting the apps for vinext: Cloudflare recommends it for new apps; the
    OpenNext apps here stay on OpenNext.
- **Staging protection (decided, not yet in place).** One Cloudflare Access
  gate over `*.staging.barrels.gd` (staff emails and the CI service token) will
  replace the shared basic-auth password. The owner chose a one-month session
  for staging, longer than the 24-hour default, for ease of access to throwaway
  data. The API host stays open because browser apps call it cross-origin;
  `X-Robots-Tag: noindex` stays on every staging host. Until the gate is live
  and checked from outside, Traefik basic auth and the Worker and Pages
  password gates stay; the PR that removes them also updates
  `docs/operations/gmsdash-on-workers.md`.
- **Progress on 20 Dec 2026.** Phase 1: Pages projects
  `barrels-docs-staging`, `barrels-signal-staging` and `barrels-mbia-staging`
  exist and build; the staging hostnames and production follow. Phases 2 to 4:
  staging Workers exist for events, gms, gmsdash, account, bookings and
  gaa-admin, but production still serves them from Docker. hr and ops are
  Worker-only: they are the first production Workers, ahead of phases 2 to 4
  (go-live planned 28 Dec, #4265); the dashboard attach is interim until the
  ADR-0083 production tofu root exists. Phase 5 (auth) not started.
- **Progress on 23 Dec 2026.** Phase 1: the three staging hosts are served by
  Pages; production projects do not exist yet. Phases 2 to 4: production Workers
  exist for all these apps since 22 Dec, without an address, so Docker still serves
  them. The Worker-to-API origin gate works on staging. Before a signed-in app
  moves, the API has to take a session's address from the trusted visitor headers,
  because every Worker call arrives from one Cloudflare address
  (`docs/operations/events-on-workers.md`).
- **Next, in order:** production cutovers for phases 1 to 4, one host at a
  time; CMS media from the droplet's local volume to R2 (a single-disk copy
  today, so it comes before the other storage moves); uploads and backups from
  Spaces to R2; then rebuilding staging on a 2 GB droplet (ADR-0083).
