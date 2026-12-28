# Port allocation

**Status:** Active reference  
**Owner:** Barrels Grenada engineering  
**Last updated:** 2026-12-17

Canonical port map for the monorepo. **This file is the single source of truth** —
when a port changes, update it here first, then propagate to the locations listed
under "Where each port lives" below.

## Rules

- Ports are **never renumbered and never reused**. A retired port stays in the
  table as retired.
- **Claim the port, the host and the reserved name in the same change** that
  plans the app, so the next person does not pick them.
- Each web app uses **one port across local dev and its container** (no
  dev/prod skew).
- Decision record: [ADR-0043](./adr/0043-hostnames-tenancy-and-port-allocation.md)
  (Accepted). `scripts/ci/check-ports.mjs` enforces the tables below.

## Port ranges

Ports 3000-3019 were assigned in arrival order and are frozen. Everything newer
is allocated by category.

| Range | Category | Notes |
| --- | --- | --- |
| `3000–3019` | Legacy, frozen | Arrival-ordered. 3008 shop, 3016 hr, 3017 business, 3018 account, 3019 commit; **3011 was never used and is never assigned** |
| `3020–3029` | Platform surfaces | 3020 developers, 3021 status |
| `3030–3059` | Barrels products | 3030 salesbus POS, 3031 tickets, 3032 passport, 3033 pay, 3034 media, 3035-3041 sector products (education, automotive, delivery, bus, park, taxi, homegrown), 3042 health (ADR-0062), 3043 shopkeeper (ADR-0063), 3044 ops, 3045 games, 3046 learn |
| `3060–3089` | Client-dedicated apps | 3060 gaa corporate, 3061 Janitor PWA and 3062 Bus PWA (Barrels products since ADR-0079, numbers kept), 3063 gms PWA, 3064 Printix scanner PWA (now a Barrels collaboration; kept here, ports are never renumbered) |
| `3090–3099` | Dev tools | 3090 UI gallery, 3091 email preview |
| `4000–4099` | Retired (Hono API) | Never reuse |
| `8000–8019` | Barrels Python services | 8000 FastAPI, 8010 ai-gateway |
| `8020–8079` | Free | Unassigned |
| `8080–8099` | Ops tools | 8080 Adminer, 8090 Traefik |
| fixed | Infrastructure and vendored | Postgres, Redis, mail, SURFACE, wis2box; see the tables below |

## Web apps

| App | Package | Port |
| --- | --- | --- |
| auth | `@barrelsgd/web-auth` | 3000 |
| gaa-admin | `@barrelsgd/web-gaa-admin` | 3001 |
| docs | `@barrelsgd/web-docs` | 3002 |
| gms | `@barrelsgd/web-gms` | 3003 |
| signal | `@barrelsgd/web-signal` | 3004 |
| mbia | `@barrelsgd/web-mbia` | 3005 |
| cms | `@barrelsgd/web-cms` | 3006 |
| elections | `@barrelsgd/web-elections` | 3007 |
| events | `@barrelsgd/web-events` | 3009 |
| cap | `@barrelsgd/web-cap` | 3010 |
| admin | `@barrelsgd/web-admin` | 3012 |
| gmsdash | `@barrelsgd/web-gmsdash` | 3013 |
| babydoll | `@barrelsgd/web-babydoll` | 3014 |
| bookings | `@barrelsgd/web-bookings` | 3015 |
| account | `@barrelsgd/web-account` | 3018 |
| commit | `@barrelsgd/web-commit` | 3019 |
| games | `@barrelsgd/web-games` | 3045 |
| learn | `@barrelsgd/web-learn` | 3046 |
| hr | `@barrelsgd/web-hr` | 3016 |
| ops | `@barrelsgd/web-ops` | 3044 |
| gaa | `@barrelsgd/web-gaa` | 3060 |

### Reserved and planned

Claimed, not built (no Compose service, Traefik route, image or DNS record).

| Port | App | Status |
| --- | --- | --- |
| 3008 | `@barrelsgd/web-shop` (`shop.barrels.gd`) | Reserved; see `docs/exec-plans/barrelsgd-migration-plan.md` |
| 3017 | `@barrelsgd/web-business` | Reserved |
| 3020 | `@barrelsgd/web-developers` (`developers.barrels.gd`) | Reserved (platform) |
| 3030 | `@barrelsgd/pwa-salesbus` (Salesbus PWA, `apps/pwa/salesbus`) | Live on Cloudflare Pages, staging and production (`docs/deployment.md`, "Shop Keeper and Salesbus (Cloudflare Pages)") |
| 3031 | `@barrelsgd/web-tickets` | Reserved (product) |
| 3032 | `@barrelsgd/web-passport` | Reserved (product) |
| 3033 | `@barrelsgd/web-pay` | Reserved (product) |
| 3034 | `@barrelsgd/web-media` | Reserved (product) |
| 3035 | `@barrelsgd/web-education` (`education.barrels.gd`) | Reserved (sector product, not built) |
| 3036 | `@barrelsgd/web-automotive` (`automotive.barrels.gd`) | Reserved (sector product, not built) |
| 3037 | `@barrelsgd/web-delivery` (`delivery.barrels.gd`) | Reserved (sector product, not built) |
| 3038 | `@barrelsgd/web-bus` (`bus.barrels.gd`) | Reserved (sector product, not built); ADR-0079 gives the host to the Bus PWA (3062) |
| 3039 | `@barrelsgd/pwa-carpark` (Barrels Parking PWA, `apps/pwa/carpark`) | On staging at `park.staging.barrels.gd` (`barrels-park-staging`); not live |
| 3040 | `@barrelsgd/web-taxi` (`taxi.barrels.gd`) | Reserved (sector product, not built) |
| 3041 | `@barrelsgd/web-homegrown` (`homegrown.barrels.gd`) | Reserved (sector product, not built) |
| 3042 | `@barrelsgd/web-health` (Barrels Health, ADR-0062) | Reserved (product, not built; the host and reserved-name move land with ADR-0062 build step 1) |
| 3043 | `@barrelsgd/pwa-shopkeeper` (Shop Keeper PWA, `apps/pwa/shopkeeper`) | Live on Cloudflare Pages, staging and production (`docs/deployment.md`, "Shop Keeper and Salesbus (Cloudflare Pages)") |
| 3061 | `@barrelsgd/pwa-janitor` (Janitor PWA, `apps/pwa/janitor`, `janitor.barrels.gd/<org>`, ADR-0079) | Live on Cloudflare Pages: staging 11 Dec 2026, production 15 Dec 2026 (`docs/deployment.md`, "Shop Keeper and Salesbus (Cloudflare Pages)") |
| 3062 | `@barrelsgd/pwa-bus` (Bus PWA, `apps/pwa/bus`, `bus.barrels.gd`, ADR-0079) | Live on Cloudflare Pages: staging 24 Dec 2026, production 27 Dec 2026 (`docs/deployment.md`, "Shop Keeper and Salesbus (Cloudflare Pages)") |
| 3063 | `@barrelsgd/web-gms-pwa` (GMS PWA) | Reserved (client) |
| 3064 | `@barrelsgd/pwa-printix` (Printix ticket scanner PWA, `apps/pwa/printix`) | Live at `scan.barrels.gd`. Filed as a client app; Printix is now a Barrels collaboration (ADR-0064), but the port stays because ports are never renumbered |
| 3090 | `ui-gallery` (UI gallery, dev only) | Reserved (dev tool) |
| 3091 | `email-preview` (email preview, dev only) | Reserved (dev tool) |

### Retired ports

Never reuse. They stay here as the record.

| Port | What it was | Status |
| --- | --- | --- |
| `3011` | Never used (the transition plan once pencilled in a GMS Admin here) | Never assign |
| `4000–4099` | The retired Hono API and weather-data proxy | Retired |

In production only Traefik's entry points are published to the host (80 and 443
publicly; the dashboard/ping entrypoint on `127.0.0.1:8080` only); app ports stay
on the Docker network and Traefik routes by hostname using an explicit
`loadbalancer.server.port` label. Postgres is the exception: it is published on
the droplet's private IP (`${CORE_PRIVATE_IP}:5432`) for the private network.

The static `apps/web/barrels` homepage has no assigned Next.js port. Port
allocation does not indicate deployment status; see the
[deployment guide](./deployment.md) and environment-specific release evidence.

Run a single app on the host with `pnpm dev:web:<name>`; run all in parallel
with `pnpm dev`.

## Domains by environment

Every hostname, in one place. Staging and production share one Traefik
config (`infra/docker/docker-compose.deploy.yml`) with `BASE_DOMAIN` set to
`staging.barrels.gd` or `barrels.gd` (`infra/docker/{staging,production}.env`).
DNS is a wildcard, so a new subdomain needs its Traefik router **and** an
entry in the allowlist of the Cloudflare "Unbuilt and unknown hosts" redirect
rule, in both environments, before launch; a name missing from that list gets a
302 to `https://barrels.gd/` at the edge and never reaches Traefik
(`docs/deployment.md`, "Unbuilt and unknown hosts"). App
metadata (Sentry, analytics, health) lives in
`packages/ui/src/lib/service-catalogue.json`; a deployed web app must have an
entry there or its image build fails.

### Served by the DigitalOcean stack (Traefik)

| Service | Local dev | Container port | Staging | Production | Health check |
| --- | --- | --- | --- | --- | --- |
| auth (Barrels ID) | `localhost:3000` | 3000 | `auth.staging.barrels.gd` | `auth.barrels.gd` | `/` |
| admin (Barrels staff / superuser console) | `localhost:3012` | 3012 | `admin.staging.barrels.gd` | `admin.barrels.gd` | `/api/health` |
| gaa-admin (GMS Admin, Met office) | `localhost:3001` | 3001 | `gms.staging.barrels.gd` | `gms.barrels.gd` | `/` (redirects to sign-in) |
| docs (on Pages; container is the way back only) | `localhost:3002` | 3002 | `docs.staging.barrels.gd` | `docs.barrels.gd` | `/` |
| gms (public weather site) | `localhost:3003` | 3003 | `weather.staging.barrels.gd` | `weather.barrels.gd` | `/` |
| signal (on Pages; container is the way back only) | `localhost:3004` | 3004 | `signal.staging.barrels.gd` | `signal.barrels.gd` | `/` |
| mbia (on Pages; container is the way back only) | `localhost:3005` | 3005 | `mbia.staging.barrels.gd` | `mbia.barrels.gd` | `/` |
| cms (Payload) | `localhost:3006` | 3006 | `cms.staging.barrels.gd` | `cms.barrels.gd` | `/admin` |
| events | `localhost:3009` | 3009 | `events.staging.barrels.gd` | `events.barrels.gd` | `/` |
| cap (public CAP alert hub) | `localhost:3010` | 3010 | `cap.staging.barrels.gd` | `cap.barrels.gd` | `/api/health` |
| gmsdash (GMS Pro, host gmspro) | `localhost:3013` | 3013 | `gmspro.staging.barrels.gd` | `gmspro.barrels.gd` | `/api/health` |
| gmsdash (old GMS Pro host: permanent 301 to the same path on gmspro, kept at least 90 days, #4264) | — | built in (`web-gmsdash-old` redirect router) | `gmsdash.staging.barrels.gd` | `gmsdash.barrels.gd` | — |
| bookings (Barrels Bookings) | `localhost:3015` | 3015 | `bookings.staging.barrels.gd` | `bookings.barrels.gd` | `/api/health` |
| account (Barrels account) | `localhost:3018` | 3018 | `account.staging.barrels.gd` | `account.barrels.gd` | `/api/health` |
| FastAPI | `localhost:8000` | 8000 | `api.staging.barrels.gd` | `api.barrels.gd` | `/api/v1/utils/health-check/` |
| Adminer (password) | `localhost:8080` | 8080 | `adminer.staging.barrels.gd` | `adminer.barrels.gd` (reserved; the Adminer service runs under the staging profile only and is never deployed to production) | — |
| Traefik fallback (`unused-planned` router, temporary redirect to `https://barrels.gd/`, #1657). Both Bus hosts use Pages and never reach it. | — | built in (`noop@internal`) | `shop.staging.barrels.gd`, `bus.staging.barrels.gd`, `mail.staging.barrels.gd` | `shop.barrels.gd`, `bus.barrels.gd`, `mail.barrels.gd` | — |
| Traefik dashboard (password) | `localhost:8090` | built in (`api@internal`) | SSH tunnel to port 8080 on the droplet (loopback only) | SSH tunnel to port 8080 on the droplet (loopback only) | — |

Internal only (no hostname): Postgres 5432 (also on the private IP, above),
Redis 6379, the ARQ `worker`, the `nhc-worker`, `prestart` (migrations),
`cms-migrate` and `traefik-socket-proxy` (Docker API for Traefik, port 2375 on an
internal network).

Admin host move (owner decision 2026-10-21): `admin.<domain>` is the Barrels
staff / superuser console (`apps/web/admin`, port 3012) and `gms.<domain>` is the
GMS Admin (`apps/web/gaa-admin`, port 3001). `gms.*` is the portal's
hostname only: `apps/web/gms` stays the public weather site at `weather.*`, and
old links to the former public `gms.*` site now land on the portal sign-in. The host move is done on staging and production
(`docs/deployment.md`, "Admin host move"). Compose service names follow the
release scope: `web-admin` is the console, `web-gmsadmin` is the portal.

The table above is what Compose routes today. `scripts/ci/check-ports.mjs`
fails when its hostnames disagree with the ``Host(`<label>.${BASE_DOMAIN}`)``
rules in `infra/docker/docker-compose.deploy.yml`.

Unbuilt and retired `*.barrels.gd` or `*.staging.barrels.gd` names outside the
Cloudflare allowlist redirect to `https://barrels.gd/` at the edge. The rule
has applied since 30 Nov 2026, with an exception for `/.well-known/` paths (issue #1657,
[deployment guide](deployment.md#unbuilt-and-unknown-hosts)). Traefik's
lowest-priority `unused-host` router stays as the origin's
fallback for an allowlisted name with no router of its own (for example
`adminer.barrels.gd`). When an app is built for a host in the redirect row, give
it its own row and remove it from the `unused-planned` router in the same
change; a host outside the rule's allowlist also joins the allowlist, in both
environments, before launch.

### Hosted on Cloudflare Pages (production and staging)

Static sites (ADR-0036 amendment, 2026-10-27). The homepage, Elections and Babydoll moved from Vercel on 15 and 16 November 2026. Each host needs its own DNS
record pointing at Pages, overriding the DigitalOcean wildcard.

Owner decision, 18 Dec 2026 (#4360): every site has a staging host. Staging projects use the production branch `staging`, have branch previews off, and sit behind Cloudflare Access.

| Site | Production | Staging (Pages project) |
| --- | --- | --- |
| Barrels company homepage (`apps/web/barrels`) | `barrels.gd` (`www.barrels.gd` redirects with a 301 through a Cloudflare Redirect Rule since 30 Nov 2026; `docs/deployment.md`, "www.barrels.gd redirect") | `barrels.staging.barrels.gd` (`barrels-site-staging`) |
| elections (`apps/web/elections`, dev port 3007) | `elections.barrels.gd` | `elections.staging.barrels.gd` (`elections-site-staging`) |
| babydoll (`apps/web/babydoll`, dev port 3014; Babydoll Beauty Bar client site) | `babydollbeautybar.com` (client domain, its own Cloudflare zone) and `babydoll.barrels.gd` (explicit DNS record; overrides the DigitalOcean wildcard); one Pages project | `babydoll.staging.barrels.gd` (`babydoll-site-staging`) |
| commit (`apps/web/commit`, dev port 3019; Barrels engineering blog) | `commit.barrels.gd` | `commit.staging.barrels.gd` (`commit-site-staging`) |
| games (`apps/web/games`, dev port 3045, Barrels Games, Barrels Bingo first, #4336) | `games.barrels.gd` (Pages project `barrels-games`, live 27 Dec 2026) | `games.staging.barrels.gd` (`barrels-games-staging`, behind Cloudflare Access) |
| learn (`apps/web/learn`, dev port 3046, Barrels Learn: Math Lab, Civic Quest, IT Lab and MYROTE) | `learn.barrels.gd` (planned; no Pages project or DNS yet) | `learn.staging.barrels.gd` (`barrels-learn-staging`) |
| docs (`apps/web/docs`, dev port 3002) | `docs.barrels.gd` (Pages project `barrels-docs`, live 28 Dec 2026; `docs/operations/pages-cutover.md`) | `docs.staging.barrels.gd` (`barrels-docs-staging`) |
| signal (`apps/web/signal`, dev port 3004) | `signal.barrels.gd` (`barrels-signal`, live 27 Dec 2026) | `signal.staging.barrels.gd` (`barrels-signal-staging`) |
| mbia (`apps/web/mbia`, dev port 3005) | `mbia.barrels.gd` (`barrels-mbia`, live 27 Dec 2026) | `mbia.staging.barrels.gd` (`barrels-mbia-staging`) |
| gaa (`apps/web/gaa`, dev port 3060; GAA corporate site) | `gaa.barrels.gd` (Pages project not created yet) | `gaa.staging.barrels.gd` (`barrels-gaa-staging`) |

The Printix scanner (`apps/pwa/printix`, dev port 3064) is also on Cloudflare Pages: `scan.barrels.gd` is the `printix-scanner` project, uploaded by hand, and `scan.staging.barrels.gd` is `events-scanner-staging`, which builds the `staging` branch behind Cloudflare Access (`docs/products/events-scanner-app.md`). Shop Keeper (`apps/pwa/shopkeeper`, dev port 3043) and Salesbus (`apps/pwa/salesbus`, dev port 3030) are on Pages the same way, one project per environment (`barrels-shopkeeper`, `barrels-shopkeeper-staging`, `barrels-salesbus`, `barrels-salesbus-staging`; live on 9 Dec 2026). Janitor (`apps/pwa/janitor`, dev port 3061; `barrels-janitor`, `barrels-janitor-staging`) is set up the same way and is live on both environments (staging 11 Dec 2026, production 15 Dec 2026). Settings and launch steps are in `docs/deployment.md`, "Shop Keeper and Salesbus (Cloudflare Pages)".

### Planned host changes and new hosts

Decisions of 2026-10-21 (ADR-0043). Nothing in this table is routed yet unless
the Status says so.

| Hostname | For | Port | Status |
| --- | --- | --- | --- |
| `admin.barrels.gd` | Barrels staff and superuser console (`apps/web/admin`) | 3012 | Live: the Barrels console (`apps/web/admin`) |
| `gms.barrels.gd` | Met office staff portal (today's gaa-admin) | 3001 | Live: GMS Admin (`apps/web/gaa-admin`). Old `gms.*` links meant the retired public weather site (now `weather.*`) |
| `hr.barrels.gd` | Barrels HR: separate multi-organisation app, organisation in the path (`hr.barrels.gd/<orgSlug>/...`) | 3016 | In development (`apps/web/hr`: staff list and record, Add staff, my leave and leave request, Advanced page), deployed on Cloudflare Workers, no public address yet (ADR-0073). HR screens stay in gaa-admin until they move. Redirects to the homepage at the Cloudflare edge (302) until it launches (`docs/deployment.md`, "hr.barrels.gd 403 (resolved)") |
| `shop.barrels.gd` | Shopkeeping: the merchant-facing shop and stores app | 3008 | Reserved; redirects to the homepage until built (#1657) |
| `shopkeeper.barrels.gd` | Shop Keeper: the till app for shops (ADR-0063), browser-only, `apps/pwa/shopkeeper` | 3043 | Live on Cloudflare Pages (`barrels-shopkeeper`); staging is `shopkeeper.staging.barrels.gd` (`barrels-shopkeeper-staging`). Both answer 200, 9 Dec 2026 (`docs/deployment.md`, "Shop Keeper and Salesbus (Cloudflare Pages)"; #2697) |
| `salesbus.barrels.gd` | Salesbus: the van-sales app (ADR-0063, ADR-0073), browser-only, `apps/pwa/salesbus` | 3030 | Live on Cloudflare Pages (`barrels-salesbus`); staging is `salesbus.staging.barrels.gd` (`barrels-salesbus-staging`). Both answer 200, 9 Dec 2026 (`docs/deployment.md`, "Shop Keeper and Salesbus (Cloudflare Pages)"; #2697) |
| `education.barrels.gd` | Sector product (Education cluster) | 3035 | Reserved; building is gated on validated demand |
| `automotive.barrels.gd` | Sector product (Automotive cluster) | 3036 | Reserved; building is gated on validated demand |
| `delivery.barrels.gd` | Sector product (Mobility cluster) | 3037 | Reserved; building is gated on validated demand |
| `bus.barrels.gd` | Bus PWA (3062, `bus.barrels.gd/<org>`, ADR-0079); was the Mobility sector product (3038) | 3062 | Live on Cloudflare Pages: staging (`bus.staging.barrels.gd`) since 24 Dec 2026, production since 27 Dec 2026 |
| `park.barrels.gd` | `@barrelsgd/pwa-carpark` (Barrels Parking) | 3039 | On staging (`park.staging.barrels.gd`), not live; how full car parks are, no payment |
| `taxi.barrels.gd` | Sector product (Mobility cluster) | 3040 | Reserved; building is gated on validated demand |
| `homegrown.barrels.gd` | Sector product (Commerce cluster) | 3041 | Reserved; building is gated on validated demand |
| `developers.barrels.gd` | Developer portal | 3020 | Reserved; redirects to the homepage at the Cloudflare edge (302) |
| `status.barrels.gd` | Status page | — | Live 8 Dec 2026, hosted by Better Stack (DNS-only CNAME, not on the droplet); `docs/operations/status-page.md` |
| `surface.barrels.gd` | SURFACE, the observation network (vendored `surface/`), on the home server marcus100 behind a Cloudflare Tunnel (#4083); sign-in required, plus Cloudflare Access on the whole host; tunnel connects to `127.0.0.1:8081`; staging name `surface.staging.barrels.gd` | 8081 | Prepared, not routed; `docs/operations/weather-marcus100.md` |
| `wis2box.barrels.gd` | Local wis2box (vendored `wis2box/`), same host and tunnel; tunnel connects to `127.0.0.1:8082`; staging name `wis2box.staging.barrels.gd`; global WIS2 stays off | 8082 | Prepared, not routed; `docs/operations/weather-marcus100.md` |
| `wis2box-incoming.barrels.gd` | Write-only MinIO S3 endpoint for eRegister on the production droplet, same host and tunnel (to `127.0.0.1:9000`), behind a Cloudflare Access service-token policy (#4083) | 9000 | Prepared, not routed; `docs/operations/weather-marcus100.md` |
| `mail.barrels.gd` | Reserved mail name, no app | — | Reserved; redirects to the homepage (#1657) |
| `janitor.barrels.gd` | Janitor: the cleaners' app (ADR-0079), a Barrels product for any cleaning organisation, browser-only, `apps/pwa/janitor`; the organisation is a path (`janitor.barrels.gd/<org>`) | 3061 | Live on Cloudflare Pages: staging (`janitor.staging.barrels.gd`) since 11 Dec 2026, production since 15 Dec 2026; both are on the Cloudflare allowlist (`docs/deployment.md`, "Shop Keeper and Salesbus (Cloudflare Pages)"; #2891) |

### Host classes and rules

- **When a new host is justified:** only when a product has a distinct audience,
  auth/session model, branding or deployment. Otherwise it is a module or path
  inside an existing product. Likely clusters: Commerce (shop/shopkeeping,
  salesbus, homegrown), Mobility (bus, taxi, delivery, park; the `transport`
  and `stores` API domains already exist), Education, Automotive. Reserving a
  name costs nothing; building an app is gated on validated demand. All sector
  products stay on `barrels.gd`: no per-sector domains.
- **Salesbus:** the `salesbus` host was retired by ADR-0043. ADR-0063 (21 Nov
  2026) brings it back for the Salesbus app (`apps/pwa/salesbus`, port 3030) by
  owner exception; `sales` stays retired. The host is out of the retired
  table now that the app is built and live on Cloudflare Pages (#2697).

- **Audience/control:** `auth` (Barrels ID); `admin` (Barrels staff and
  superuser console, port 3012); `gms` (Met office staff portal, port 3001).
- **Product hosts:** `bookings`, `events`, `hr`, `shop`, `signal`, `elections`,
  `gmsdash`, `cap`, `weather`, `docs`, `cms`, `mbia`.
- **Platform:** `api` (a single host); `status` and `developers` reserved.
- **Ops:** `traefik`, `adminer`. **Target:** basic auth plus an IP allowlist
  on staging; Cloudflare Access only on production. **Today:** Adminer keeps its own
  basic auth (Traefik `basicauth` middleware in `docker-compose.deploy.yml`); every staging
  host sits behind the one Cloudflare Access gate over `*.staging.barrels.gd`.
- **Single-level hostnames only** (no `docs.weather.*`). Staging uses the
  `.staging.` infix.
- **Tenants are paths** on product hosts, keyed by the organisation slug
  everywhere (`hr.barrels.gd/<orgSlug>/...`, `bookings.barrels.gd/<orgSlug>`;
  bookings' existing `public_slug` stays as an alias). Client sites are
  `<client>.barrels.gd` now; client-owned custom domains come later.
- **Cookies:** host-only, `HttpOnly`, `SameSite=Lax`, `Secure`, `__Host-` prefix
  as the target (the SSO state cookie on `Path=/auth` can only take
  `__Secure-`). `Domain=` is never set.
- **Sign-in return hosts:** exact registry origins only; the app is passed
  explicitly, not guessed from the hostname label. Built (P1): the auth app
  (`apps/web/auth/src/lib/return-to.ts`) ignores `.`-prefixed and wildcard
  entries. Compose gives `web-auth` exact `https://` origins; `web-docs` and
  `web-gms` still pass the ignored `.${BASE_DOMAIN}`, so for them only the
  configured `*_APP_URL` origins count (see `docs/env.md`).
- **Second registrable domain:** required before any of uploads served from a
  Barrels hostname, tenants authoring HTML/themes/scripts, a client gaining DNS
  or deploy control of `<client>.barrels.gd`, or a site-builder product. It
  must be a Barrels-owned domain (not the owner's personal `eugine.me`). Until
  then, only the guardrails above.

### Retired hostnames

Not routed (or routed only until a cutover completes). **Never reassigned.**
Old CORS lists in `infra/docker/.env.*.example` still name some of them.

| Hostname | Replaced by | Status |
| --- | --- | --- |
| `gmsadmin.*` | `gms.*` (Met office staff portal) | Retired |
| `gaa-admin.*` | `gms.*` | Retired |
| `wxwatch.*`, `wxproducts.*` | modules inside gaa-admin | Retired |
| `sales.*` | module inside gaa-admin; ADR-0063 brought `salesbus` back as its own app (port 3030), `sales` stays retired | Retired |
| `hurricane.*` | docs (redirect-only during the rename) | Retired |
| `spice.*` | retired Spice weather app | Retired |
| `proxy.*` | retired Hono weather-data proxy (port 4000 range) | Retired |
| `grenmet.*` | the old project name | Retired |

`gaa.*` is not retired: it is the GAA corporate site (`apps/web/gaa`), built and
not deployed.

The browser-facing API origins are `BACKEND_CORS_ORIGINS` in
`infra/docker/{staging,production}.env`. cap and gmsdash call FastAPI from
their servers only, so they are not listed there.

## Reserved names

These names cannot be claimed as an organisation slug or a host label by
anyone except the platform. Every hostname in the tables above (live, planned
or retired) must appear here; `scripts/ci/check-ports.mjs` checks it. The API
enforces the list for organisation slugs, booking `public_slug`s and events
organiser addresses from `apps/api/fastapi/src/utils/reserved_names.py`;
`tests/test_reserved_names.py` fails if the two differ or if a top-level route
folder of `apps/web/bookings` (or `apps/web/hr`) is missing from the list.

- **Identity and access:** app, apps, account, accounts, id, login, signin, signout, signup, sso, oauth, auth, admin, root, superuser, staff, internal.
- **Environments:** staging, stg, dev, test, preview, sandbox, demo, beta.
- **Ops:** ops, status, health, metrics, monitor, grafana, traefik, adminer, db, redis.
- **Mail:** mail, smtp, imap, mx, autodiscover, autoconfig, send, bounce, email, notify, news.
- **Files and static:** cdn, static, assets, media, files, uploads, images, storage, s3.
- **Help and legal:** help, support, legal, privacy, terms, security, abuse, postmaster, hostmaster, webmaster.
- **Money:** billing, pay, payments, checkout, invoices.
- **Machine endpoints:** webhooks, hooks, callback, ws, mcp, ai, api, csp-report, developers.
- **Product and client hosts:** bookings, events, hr, shop, shopkeeper, salesbus, signal, elections, gmsdash, gmspro, cap, weather, docs, cms, mbia, babydoll, commit, gms, janitor, bus, games, learn, surface, wis2box, wis2box-incoming.
- **Reserved sector products (not built):** education, automotive, delivery, park, taxi, homegrown, shopkeeping.
- **Retired hosts:** gmsadmin, gaa-admin, wxwatch, wxproducts, sales, hurricane, spice, proxy, grenmet.
- **Brand and generic words:** www, barrels, gaa, passport, rewards, contacts, business, tickets, studio, org, me, public, embed, widget, manage, booking, settings, new, search, about, reminders, waitlist.

## APIs

| Service | Port | Source of default |
|---|---|---|
| FastAPI | 8000 | `apps/api/fastapi/docker-compose.yml` |
| ai-gateway (planned, not built) | 8010 | Reserved |

## Infrastructure & dev tools

| Service | Port |
|---|---|
| Postgres | 5432 |
| Redis | 6379 |
| Adminer (DB browser) | 8080 |
| Traefik dashboard | 8090 |
| MailCatcher (web UI / SMTP) | 1080 / 1025 |

## Vendored ops apps (host Docker stacks — see `VENDORED.md`)

| Service | Port(s) | Source |
|---|---|---|
| SURFACE web (nginx) | 8081 | `surface/.env` (`NGINX_PORT`) |
| SURFACE postgres (timescaledb) | 5433 | `surface/docker-compose.yml` |
| wis2box nginx | 80 | `wis2box/docker-compose.override.yml` |
| wis2box UI (direct) | 9999 | same |
| wis2box minio (S3 / console / sftp) | 9000 / 9001 / 8022 | same |
| wis2box mosquitto (MQTT / WS) | 1883 / 8884 | same |
| wis2box mqtt metrics collector | 8001 | `wis2box/docker-compose.monitoring.yml` (prometheus itself is internal-only, 9090) |
| wis2box grafana | 3100 | same |

SURFACE originally shipped on 8080 and 5432; both were remapped to coexist with
Adminer and grenmet-postgres.

### Reserved on marcus100 (SURFACE and wis2box stacks)

The always-on home server marcus100 (`docs/operations/weather-marcus100.md`) runs
the SURFACE and wis2box Compose stacks next to the agent worktrees and their
test databases. These host ports are published on `127.0.0.1` there (from
`docker ps`, 17 Dec 2026) and are **reserved**: nothing else in this repository
starts a dev server, container or test database on them. The tunnel names in
"Planned host changes and new hosts" connect to the first four.

| Port | Bound by | Stack |
| --- | --- | --- |
| 8081 | nginx, `surface-marcus100-nginx-1` (container port 80) | SURFACE web |
| 8082 | `wis2box-marcus100-web-proxy-1` (container port 80) | wis2box web proxy |
| 8083 | `wis2box-marcus100-web-proxy-1` (container port 81) | wis2box web proxy: second listener |
| 9000 | `wis2box-marcus100-minio-1` | wis2box S3 (`wis2box-incoming`) |
| 3100 | `wis2box-marcus100-grafana-1` (container port 3000) | wis2box monitoring |

All other ports of those stacks (Postgres, Redis, Elasticsearch, Prometheus,
MQTT and so on) stay on the Compose networks and are not published. The table
under "Vendored ops apps" describes the older layout on a developer machine;
on marcus100 this section is the record. The disposable API test database
(`scripts/agents/test-db.sh`, `127.0.0.1:5433`) is ours and is the only thing
that uses 5433 there: SURFACE's database is not published on marcus100. Before
adding a host port for a new dev service, run
`docker ps --format '{{.Names}} {{.Ports}}'` and `ss -ltn` and pick one outside
this list.

### Vendored exceptions inside Barrels ranges

Vendored software keeps its own ports. A vendored port that falls inside a
Barrels range must be listed here, or `check-ports.mjs` fails.

| Port | Service | Inside range |
| --- | --- | --- |
| 8001 | wis2box mqtt metrics collector | `8000–8019` (Barrels Python services) |
| 8081 | SURFACE web (nginx) | `8080–8099` (ops tools) |
| 8082 | wis2box web proxy (marcus100) | `8080–8099` (ops tools) |
| 8083 | wis2box web proxy, second listener (marcus100) | `8080–8099` (ops tools) |
| 8022 | wis2box minio sftp | `8020–8079` (free) |

## Where each web-app port lives

Changing a web app's port means editing **all** of these so they agree (and
ports are never renumbered; this list is for adding an app).
`node scripts/ci/check-ports.mjs` (run by `pnpm test:delivery` in CI) fails when
any of them disagrees with this file, when two apps share a port, when an app
uses a port reserved for another or retired, or when ranges overlap:

1. `apps/web/<app>/package.json` — `dev` and `start` (`--port`)
2. `apps/web/<app>/Dockerfile` — `EXPOSE` and `ENV PORT=` (deployed apps only)
3. `infra/docker/docker-compose.deploy.yml` — Traefik `loadbalancer.server.port` label and the health check
4. `scripts/ci/release-scope.mjs` — the image's `port` (the GitHub workflow matrices read it)
5. `apps/web/<app>/AGENTS.md` — the "Port **N**" header
6. This file

A new app host also needs two steps outside the repository:

1. **Origin header.** The Cloudflare origin-secret rule lists hostnames, built
   from `PUBLIC_HOSTS` and `PRIVATE_HOSTS` in
   `scripts/production/cloudflare_rulesets.py` (add the host there in the same
   pull request). After the release that adds the host, re-apply the rule for
   each environment:
   `python3 scripts/production/cloudflare-origin-header.py --environment <env> --apply`
   ([Cloudflare proxy runbook](operations/cloudflare-proxy.md), step 3). Without
   it, every request to the new host answers 403 once the proxy gate is on. The
   account app's host was added this way (staging on 2026-11-14; production
   answers 307 to its sign-in page on 1 Dec 2026, so it is done there too).
2. **Redirect allowlist.** Before launch, add `<name>.barrels.gd` and
   `<name>.staging.barrels.gd` to the allowlist of the Cloudflare "Unbuilt and
   unknown hosts" redirect rule (dashboard → `barrels.gd` → **Rules** →
   **Redirect Rules**; `docs/deployment.md`, "Unbuilt and unknown hosts").
   Without it, the new host answers 302 to `https://barrels.gd/` at the edge.

## Auth return-host / CORS allowlists (env files — edit manually)

These live in `.env.local` / `.env.local.example` and reference `localhost:<port>`:

- `apps/web/auth/.env.local` — `AUTH_ALLOWED_RETURN_HOSTS` must list every web app
  that redirects back to auth: `localhost:3001,localhost:3002,localhost:3003,localhost:3004`
- Each delegating app's `.env.local` — `AUTH_ALLOWED_RETURN_HOSTS=localhost:<its-own-port>`
- `apps/api/fastapi/.env.local` — `BACKEND_CORS_ORIGINS` includes the web-app origins

In staging/production these use real `*.barrels.gd` hosts, not localhost ports.
Compose gives `web-auth` exact origins (ADR-0043); the `.${BASE_DOMAIN}` suffix
that `web-docs` and `web-gms` still pass is ignored by the code. The full list is
in [env.md](env.md) (section "`AUTH_ALLOWED_RETURN_HOSTS` — how it works").
