# Analytics and monitoring rollout

**Status:** Active reference. Production monitoring is on: ten Better Stack monitors and three heartbeats, declared in `scripts/monitoring/betterstack.json`. Staging is covered by the probe runner only, with a known gap (staging probes report gated web apps as down; see "Known gap" below)
**Owner:** Barrels Grenada engineering
**Last updated:** 2026-12-11  

Roll out **development → staging → production**. A successful `dev` push is not
production delivery. The owner confirmed on 2026-10-03 that all providers use free
plans. This does not verify individual account allowances; keep quota-dependent
creation disabled until the actual included limits are checked. No subscriptions, overages, infrastructure, automatic AI
remediation, Discord integration or application deployment was added in this pass.

## Source of truth

### Where visitor numbers come from

| Screen | Counts | Covers |
| --- | --- | --- |
| Cloudflare Web Analytics | every visit, without cookies | every site behind the `barrels.gd`, `eugine.me` and `babydollbeautybar.com` zones, staging and our own checks included (filter by host) |
| Google Analytics | visitors who accept | one property for each public production site |
| PostHog Web analytics | every visit: without cookies or an id unless the visitor accepts | public pages of Events and Signal only |

PostHog Web analytics reads only `$pageview` and `$pageleave`. Until 1 January
2027 the code sent neither, so its weekly digest showed zero. Countries,
devices and referrers stay empty there by design. Weather and MBIA wait for a
separate PostHog project for each client (ADR-0033, #2672).

A visit without acceptance is sent in PostHog's cookieless mode. It needs
**cookieless tracking** switched on in the PostHog project (Settings, Web
analytics); until then PostHog drops those events and nothing else changes.
Their visitor numbers are unique within one day only: the hash changes daily.

### Check public website coverage

Run `node scripts/integrations/analytics-status.mjs` from the repository root.
It reports each app/environment separately: no public analytics, missing ID,
provider settings awaiting verification, configured, or delivery verified.
Configured does not mean Google has received an event. Browser analytics is production-only: `barrels.gd` and its public subdomains. Staging, local development and previews never collect, even with old consent or provider IDs. Operational Sentry and availability checks remain environment-specific.

Weather, Docs, MBIA, Signal, Elections and public Events discovery pages mount the shared consent provider.
Barrels' static build emits the same consent policy and Google transport as
browser modules, with no framework dependency. The consent provider (GA4 and the
consent-gated PostHog provider) collects only home, event and group discovery pages on
Events; its organiser console, member pages and sign-in remain excluded from it, alongside
Auth, Admin and CMS. The owner's 22 Nov 2026 decision supersedes that exclusion for the
cookieless signed-in funnels only, described in
[Signed-in funnels](#signed-in-funnels-cookieless-posthog). Those funnels send only
the named events listed there, from the bookings business pages, the Events event page,
ticket checkout and order confirmation, and the account sign-in pages. They carry only
allow-listed ids and enums. They never send names, emails, free text or URLs, and they run only on
production `barrels.gd` hosts with the production build. The consent provider and GA4 stay
as they were.

For each additional public site, create/select its own GA4 property and web
stream, record its `G-…` ID and exact origin under the production environment
in `packages/ui/src/lib/service-catalogue.json`, and verify account access and
retention settings before setting the corresponding verification flags and
`status: configured`. Do not copy the Weather staging ID to other sites or to
production. Build and deploy the
affected app after changing the catalogue; Barrels and Elections deploy through
their Cloudflare Pages projects.

Verify a consented visit in Google Analytics Realtime before recording delivery
evidence. Test a fresh browser: no Google requests before consent, one page view
after Accept, no query strings or private data in events, and no new events
after Decline. Loading `gtag.js` alone is not delivery evidence. The shared
transport uses Google's documented Arguments command format and preserves the
loader's queue when consent is withdrawn. PostHog failure does not disable GA4.

The measurement ID is public configuration, not a password. Property creation
and reporting verification require access to the owner's Google Analytics
account; repository tests cannot establish either.

### Production-only owner decision

On 2026-10-05 the owner excluded all staging subdomains from browser analytics.
This supersedes the earlier Weather staging continuity exception. All staging GA4
and PostHog mappings are empty; runtime policy rejects non-production destinations
and the catalogue validator rejects attempts to configure them. Previously created
staging properties remain unused; historical provider data is not deleted.
The currently deployed old Weather staging tag stops after the corrected release
is deployed. Do not claim the live tag is disabled before that rollout.

[Service catalogue](../../packages/ui/src/lib/service-catalogue.json) records every
app, owner, environment, deployment target, provider mapping and coverage status.
`development` means local dev; it is not staging. Personal and NISA application
code is outside this repository. NISA's URL and ownership remain unconfirmed.
Events discovery is public; private routes never mount optional analytics.

GA4 and PostHog mappings are public ingestion identifiers, never management
credentials. No GA4 mapping means no collection. PostHog is the one exception
(#2637): its project key is not stored in the catalogue; see
[Consent-gated PostHog](#consent-gated-posthog-run-time-key). Retention and access controls must
both be verified before a mapping can become configured. The validator rejects
reused destinations across apps/environments, staff GA4, malformed hosts and
unsupported delivery claims. Empty mappings are deliberate; do not copy legacy
shared keys into every row.

Build and runtime Sentry routing use the same catalogue. **Preserve existing Sentry
reporting and include the deployed Next.js apps, API and worker.** The owner explicitly
accepted shared Barrels/GAA project access for this repository on 2026-10-03.
Each staging entry references `SENTRY_DSN_STAGING` / `grenmet-staging`; production
references `SENTRY_DSN_PRODUCTION` / `grenmet-production`. This supersedes the
previous separation requirement for this repo and the temporary disable decision.
Missing staging credentials never select production credentials. Personal/NISA
repositories do not inherit these secrets. Development remains opt-in through local
SDK configuration. The static homepage has no JavaScript runtime; it retains build
checks and external uptime rather than adding an error SDK solely for static text.
Elections is hosted separately on Cloudflare Pages and requires the existing SDK's public DSN,
environment, project and source-map token in its Pages build variables; GitHub
secrets do not automatically reach Cloudflare Pages. Catalogue configuration does not prove
live delivery. Browser/server/worker and source-map acceptance remain pending.
GA4 mappings are configured for the seven public production origins; PostHog mappings remain empty, and the consent-gated PostHog key comes from the run-time environment instead (#2637). Source-map upload and
browser/server releases use `NEXT_PUBLIC_RELEASE` (the build commit).
Performance transactions are dropped and sampling remains zero until sanitation
and free quota can be verified; replay/profiling/log ingestion remain disabled.

## Public collection

The shared provider serves Elections, GMS, Docs, Signal, MBIA and public Events discovery. It imports the
existing PostHog SDK on Events and Signal when a key is set, and loads GA4 only when analytics is accepted.

Accepted means a saved Accept or, with no saved choice, a visitor outside `OPT_IN_COUNTRIES` (the EEA, the UK, Gibraltar and the Crown dependencies) (ADR-0075
decision 12). Events reads `CF-IPCountry` on the server; the static Signal site asks Cloudflare's
`/cdn-cgi/trace` from the browser. Anything unknown counts as declined. Everyone else on Events and
Signal is counted by page view only, with `cookieless_mode`: no cookie, no stored id, no identify, no
named actions and no GA4.

The question is one shared prompt (#2703, `packages/ui/src/components/consent-prompt.tsx`): one line,
Accept and Decline at the same size, a Details link, no dialog and no second layer. It is shown after the
first interaction or a few seconds and needs no analytics key. A "Privacy choices" link in the app footer
reopens it (no floating button); withdrawing is one tap there.

The static barrels.gd site uses the same prompt and the same cookie (#2703 slice 2): `analytics.mjs` reads and
writes `barrels_consent` with the rules in `consent.ts`, which `build.mjs` copies to `dist/consent.js`, and its
"Privacy choices" link is in the footer. An Accept or Decline made on another Barrels site counts on barrels.gd
and the reverse. Its Google Analytics stays behind Accept. The prompt is a bar on the bottom edge at every width
(#2800). Elections is the one exception: it keeps a local-only choice and neither reads nor writes the shared cookie. The phone apps on `pwa-kit` show no prompt yet.

What the choice controls today, per app:

- Elections, GMS, Docs, Signal, MBIA and the public Events discovery routes: Accept starts GA4 on
  approved production origins, and PostHog on Events and Signal when the run-time key is set (#2637); Decline, withdrawal or a browser signal
  stops them and removes their identifiers, leaving only the cookieless page count on Events and Signal. A Decline made in another tab or on another Next.js Barrels
  site is picked up on the storage event, on window focus, or within 60 seconds.
- Bookings, Account and sign-in (auth) show the prompt and store the choice, but neither Accept nor
  Decline changes what they send today. Bookings and Account (and Events, beside its GA4) send the
  cookieless funnel events of `funnel-analytics.ts` (below), which do not pass through the
  consent-gated runtime and do not read the choice: they run without a prompt, also after a Decline,
  and stop only for DNT/GPC or the kill switch. Auth sends no
  browser analytics at all: its `PostHogProvider` is mounted without `app`, so it renders its children
  and nothing else. The stored choice is there for the later slices that gate signed-in product
  analytics on it.

Storage: an Accept lasts 183 days; a Decline does not lapse (its cookie asks for 400 days). On the Next.js apps under `*.barrels.gd` it is a first-party cookie
(`barrels_consent` on `.barrels.gd`; staging sites share `barrels_consent_staging` on
`.staging.barrels.gd`; any other host keeps a host-only cookie) plus the site's local key as a fallback.
The cookie holds the version, the choice and the time it was made, nothing else. The rules are
`packages/ui/src/lib/consent.ts`. Elections writes no cookie (its rule: no cookies of its own): a choice
made there is kept in its local key only and so is not carried to other sites, while a choice made on
another Barrels site is still read there. A Decline stops the collectors and clears their identifiers at
once on the page where it is made, even when the browser refuses to store it; an Accept that cannot be
stored does not count.

Browser signals: Global Privacy Control and Do Not Track (`navigator.doNotTrack` of `1` or `yes`,
`window.doNotTrack`, `navigator.msDoNotTrack`) count as Decline. The prompt does not ask, and nothing is
stored while a signal is present, including when the person opens "Privacy choices" and clicks: the panel
says the browser has turned analytics off, Accept is disabled, and an earlier stored choice is left as it
was.

Residual risk, accepted by the owner (decision of 6 December 2026: an Accept counts on every Barrels
app, and people are asked once). The choice is shared across `*.barrels.gd` by a page-written cookie, so
any script on a host under the zone, staging included, could write an Accept that other apps honour
until the person next chooses. The impact is limited to the consent-gated, sanitised analytics above;
the durable fix, a server-set choice, is tracked in #2749.

Withdrawal stops adapters and removes managed/legacy analytics identifiers.
No fallback IDs, user identity, arbitrary paths, queries, fragments, search text,
form values, draft IDs or election predictions are sent. No campaign collection
is enabled until campaign codes and referrer hosts have a reviewed allowlist.

The typed version-1 event catalogue and runtime validator reject unknown events
and properties. Explicit interactions are marked at reviewed links or handlers;
SDK DOM autocapture is disabled. Elections has the shared consent wrapper and reviewed page/link events. Atlas
year/map/constituency interactions and completed clipboard-share events remain
deferred following the separate education-release commit; their schemas are
defined but their interaction producers are not wired. GMS forecast tabs and public section navigation,
Docs/Signal content sections, and selected MBIA/Signal navigation links are wired.
Not every planned surface is instrumented yet: published warning/download actions,
MBIA external links/filters, full staff/CMS business outcomes and the homepage link
conversion remain rollout work. The static homepage uses the shared consent policy and Google transport emitted by its build.

### Verified GA4 configuration on 2026-10-05

The owner signed into the existing Analytics account and approved consent-controlled
page views and explicitly tracked interactions, with Enhanced Measurement disabled.
Eleven new properties/web streams were created; the original Weather staging stream
was retained. Every property has one administrator, two-month event retention,
14-month user retention with activity resets off, Google signals off, and ads
personalization disallowed in all regions. These are provider configuration checks,
not proof that the new release has delivered events. Existing Weather staging shows
recent traffic; it is now excluded by policy. Fresh consent and Realtime acceptance for production still belongs to deployment.

| Site | Staging measurement ID | Production measurement ID |
| --- | --- | --- |
| Barrels website | Disabled by owner | `G-0JBCYK5VWB` |
| Elections | Disabled by owner | `G-7Q58MQM26M` |
| GMS Weather | Disabled by owner | `G-DV1WPSG2CF` |
| GMS Docs | Disabled by owner | `G-0X655FY41Y` |
| MBIA | Disabled by owner | `G-21V6Z1ZG94` |
| Signal | Disabled by owner | `G-9BPVBYLB8B` |
| Events discovery | Disabled by owner | `G-EWCBDHLJ5G` |

Only exact production catalogue origins collect. Staging deployment verifies that analytics stays off; it is not a collection pilot. `www.barrels.gd` redirects to `barrels.gd`,
so it uses the destination site's stream. Unassigned previews, API endpoints,
Auth, GMS Admin and CMS have no browser GA4. Availability and Sentry cover those
operational services. Personal and NISA sites remain outside this repository.
Deploy the rebuilt Docker sites through staging and production; deploy Barrels
and Elections through their separate Cloudflare Pages projects before claiming activation.

### Consent-gated PostHog (run-time key)

Until 5 Dec 2026 the consent prompt never started PostHog: it read the key only
from the catalogue's `posthog` mapping, which is empty for every app, while the
key the deploy supplies reached only the cookieless funnels below (#2637). The
prompt now takes the key from the app's own server at run time
(`NEXT_PUBLIC_POSTHOG_KEY` and `NEXT_PUBLIC_POSTHOG_HOST` in `/runtime-env.js`),
because web images are built once without it and re-tagged for each environment.

PostHog starts only when all of these hold: the visitor accepted analytics; the
origin is a production origin the catalogue approves for analytics (configured,
retention and access verified); the app is Events or Signal; the app's service
receives a public project key (`phc_...`); and the host is unset (US cloud, the default) or one of the two PostHog cloud
hosts. Anything else leaves PostHog off and Google Analytics unaffected. The SDK
settings keep autocapture, session replay and anonymous person profiles off.
It sends the reviewed events of `analytics-policy.ts`, plus `$pageview` and
`$pageleave` with a section address (see "Where visitor numbers come from").

| Site | Consent-gated PostHog |
| --- | --- |
| Events discovery, Signal | On after Accept, once the key is deployed: `web-events` receives both names, Signal reads them from its Pages build variables, and their security policy lists the PostHog ingest hosts in `connect-src`. Both privacy pages name PostHog |
| Weather, MBIA | Off. They are GAA's and GMS's sites, whose data those clients own (ADR-0033), and their analytics stay separate from Barrels' own (#2672). They wait for the owner's decision on a separate PostHog project and key per client; `web-gms` and the MBIA build receive no key and the code ignores one if it arrives |
| Docs, Elections | Off: static exports have no `/runtime-env.js`, so no key reaches them |
| barrels.gd | Off: the static build has no run-time settings |

`scripts/production/render-env.test.mjs` pins this: Events and Signal must
receive both names, Weather and MBIA must receive neither, and a new mount has
to be reviewed there. A value in `NEXT_PUBLIC_POSTHOG_KEY` without the `phc_`
prefix (for example a personal API key set by mistake) is never served in
`/runtime-env.js` and switches PostHog off. After Accept PostHog receives the
visitor's IP address; the owner can turn on "Discard client IP data" in the
PostHog project settings.

### Erasing a deleted account

Account deletion queues the account id, and an hourly worker job asks PostHog to
delete that person and their events. The job is off until `POSTHOG_PERSONAL_API_KEY`
and `POSTHOG_PROJECT_ID` are set (`docs/env.md`); requests wait in the queue
meanwhile. Until then, delete by hand: in PostHog open People, search the account
id, and delete the person together with their events.

## Signed-in funnels (cookieless PostHog)

Owner decision, 22 Nov 2026: the signed-in funnels in bookings, events and
account use cookieless PostHog. This section is the policy. The allowed events
are exactly these, and nothing else is sent from these pages:

| App | Pages | Events |
| --- | --- | --- |
| bookings | business booking page | `page_view` (page `business`), `service_selected`, `slot_selected`, `booking_submitted`, `booking_confirmed` |
| events | event page; ticket checkout and order confirmation | `page_view` (page `event`), `event_viewed`, `checkout_started`, `order_completed` |
| account | sign-in hand-off | `sign_in_started`, `sign_in_completed` |

Each event carries only allow-listed ids and enums: the business slug, service
id, listing id, the page name and the app. Never a name, email, phone number,
free text, query string, path or URL. Unknown keys are dropped.
Events of the signed-in pages do not run unless the build is production
(`NEXT_PUBLIC_ENVIRONMENT=production`) on a production `barrels.gd` host. Staging,
localhost and preview hosts send nothing. Do Not Track (`1` or `yes`) and Global
Privacy Control switch collection off.

The funnels are sent with `@barrelsgd/ui/lib/funnel-analytics`: a `fetch` to
PostHog's capture endpoint, with no SDK, no cookie and no web storage. The
kill switch is `NEXT_PUBLIC_FUNNEL_ANALYTICS_ENABLED` set to `false`, `0`, `off`
or `no` (any case). Nothing is stored on the device, so the consent provider
above is not involved. Whether that is enough in each market is the owner's
decision. PostHog still receives each request's IP address; `$geoip_disable`
stops the location lookup, not the receipt of the address. The key belongs to
production only. Settings and the deploy note are in
[docs/env.md](../env.md#funnel-analytics-bookings-events-account). This does not
change the PostHog mappings in the service catalogue, which stay empty. The
funnels load no SDK, so `window.posthog` is never defined by them, and they send
nothing from a home page: check a business booking page or an event page.

### Production values the owner sets (#2637)

Names only; values never go in the repository.

| Name | Where | Value |
| --- | --- | --- |
| `NEXT_PUBLIC_POSTHOG_KEY` | GitHub `production` environment **secret** (already exists there; check its value) | PostHog project API key (`phc_...`, public by design) |
| `NEXT_PUBLIC_POSTHOG_HOST` | GitHub `production` environment variable (optional; US is the default) | `https://us.i.posthog.com` |

Then one owner-merge change to `.github/workflows/deploy.yml`: pass both names in
the env of the step that runs `scripts/production/render-env.py`, next to
`NEXT_PUBLIC_TURNSTILE_SITE_KEY` (key from `secrets.`, host from `vars.`). `render-env.py` itself needs no change: it
already writes both names to the deploy env file and validates the host. Do not
set them on staging; the code also refuses to send outside production hosts.
After the next production deploy, `/runtime-env.js` on bookings, events and
account shows both values, and PostHog Live shows a `page_view` from a business
booking page. The security policy of the three apps already lists both PostHog
ingest hosts in `connect-src` (connect only, no script). The list is fixed at
image build time, so it cannot follow a run-time value; an unused `connect-src`
entry sends nothing.

GA4 events carry `release` from `NEXT_PUBLIC_RELEASE` (the deployed image tag,
`SENTRY_RELEASE` in the deploy env), not `unknown`. No owner step.

## First-party daily totals

The first-party nightly rollup writes the last two finished UTC days to
`analytics.daily_count`. Bookings counts business events from its history.
Events counts `order_completed` on fulfilment for online payments and on
creation for free claims and outlet sales. A later refund keeps the original
count. Events also counts surviving `rsvp_created` rows on their creation day.
The rollup upserts positive totals, so deleting the last RSVP in a previously
counted cell leaves the stored total in place.
Both Events counts belong to the listing organiser's organisation, with
Barrels used for organisers without an organisation. Auth counts
`sign_up_completed` for Barrels on the account creation day. Self-service
accounts can keep the staff registration flag after mailbox proof. The rollup
leaves out still-unproved rows with that flag and accounts with a staff
onboarding creation audit entry. Other admin, test and seed accounts can count.
Events and Auth skip missing organisations and write totals without dimensions.
The organisation dashboard withholds each daily count below five.

The 05:10 UTC job counts and upserts each source and day in its own savepoint.
An isolated failure rolls back that source/day and emits one error with the
source name, UTC day and traceback. Exception details that could carry row
values are removed. The job commits the successful counts from both days,
then fails with a summary of the affected sources. Sentry Cron records an
error check-in when enabled. The individual errors are sent to Sentry error
tracking, and the summary is excluded from error events. ARQ marks the job
failed without a retry. Cancellation or loss of the database connection
aborts the run.

The next run repairs missing or stale counts for days still in its two-day
window once the source recovers. A day outside that window needs a targeted
rerun.

## Operational collection

FastAPI request logs now use registered route templates, status and duration;
they no longer print raw paths, Origin or request-header values. Optional Redis
counters use status classes and coarse timings, with 14-day expiration and a
50 ms failure bound. They count requests, **not people**. Auth's duplicate
Next.js/PostHog producer was removed: API status totals are the available auth
aggregate, not a claim of end-to-end workflow completion.

ARQ records completion and failure totals for the job names in
`operational_metrics.COUNTED_JOBS`. Daily totals expire after 14 days.
Redis counts the same job, execution and outcome only once within an hour.
Each marker uses a hash of the job name and execution ID. The one-hour expiry
limits memory use on the queue server, so a later replay can count again.
Delivery retries still follow the durable outbox rules.

A worker heartbeat
means a successful CAP polling run, not startup and not proof that every queued
business operation succeeded. Individual delivery failures remain in their
existing durable outboxes/Sentry. Outbox dead letters and backlog are now
counted (see "Outbox dead letters and backlog" below).

Internal commands (no public telemetry endpoint or database migration):

```bash
# From apps/api/fastapi, with the correct environment's Redis:
TELEMETRY_ENABLED=true TELEMETRY_ENVIRONMENT=development \
  TELEMETRY_REDIS_URL=redis://host.docker.internal:6379/0 \
  uv run --frozen --package fast-back python -m src.metrics_report --days 1
# --days is a rolling window and never "complete". --complete-day reads only the
# previous full UTC day of job counters; it is "complete" when every job in
# operational_metrics.JOBS ran. The daily monitoring receipts (#646) read the same
# counters but need only their four tracked jobs; see
# docs/operations/launch-monitoring-inputs.md.

# From the repository root; outputs are new governed datasets:
python3 scripts/monitoring/probe.py --environment staging \
  --output /tmp/staging-probes.jsonl --state /tmp/staging-probe-state.json
python3 scripts/monitoring/report.py --samples /tmp/staging-probes.jsonl \
  --output /tmp/monitoring-reports
python3 scripts/monitoring/provider-evidence.py --output /tmp/provider-evidence.json
```

Redis reports use UTC calendar-day buckets and label partial coverage. Probe
reports contain rolling 24-hour and 7-day windows and separate Barrels, GAA,
personal and unconfirmed owners. Missing provider data is null/unknown; a real
observed zero remains zero. Stale probe data cannot imply current health.
The CLI evidence export uses read-only GitHub/Sentry access, excludes issue text
and identities, and keeps legacy mixed-project Sentry counts unattributed.
It does not pretend that an empty production error query proves working delivery.

### Database check-up (#2196)

Once a month, and after an incident with slow pages, look at the databases themselves:

```bash
docker exec <api container> python -m src.operations.database_report
```

It only reads, takes a few seconds, and prints names, counts and sizes: no row, no
stored value and no address. `--json` is for a program, `--min-rows` says from which
size a table counts (1,000 rows): on a small one a missing or idle index makes no
difference. The output describes a running database: keep it out of public issues and pull
requests. The exit code is 1 when a database could not be read. The addresses come from
the environment, as for the migrations at the start; a database without one is named at
the end, and one where our migrations never ran is not looked at. (On a development machine that keeps them in `.env.local`, export them first.)

| Part | What to do with it |
| --- | --- |
| Different from what our migrations build | Somebody changed it by hand, a migration did not finish, or the table is older than our migrations and has another name for the same thing. A later migration that uses the name fails there and passes in the tests, so repair it in a migration. |
| Foreign keys without an index | Add the index where rows of the other table are deleted. The automatic test knows all of them; this part says which are on tables of some size. |
| Rules the database does not hold up | A key or check that is not applied, or was added without a look at the old rows, an index whose build failed, an id with no key, a status that takes any text. Check the rows first, then repair the rule in a migration. |
| Indexes nobody has read | Drop one only when it was counted for a whole month. The heading of each database says since when it counts; a new index counts from its own first day. |
| Two indexes for the same columns | Drop one in a migration. |
| Largest tables, tables searched without an index, statements that took the most time | Where to look when a page is slow. Statements are counted only where the extension `pg_stat_statements` is installed; the report says what one does and to which tables, never its text. |

What is known and may stay for now is in
`apps/api/fastapi/src/operations/schema_checks_known.txt`, each line with its reason. The
CMS has its own database, which this command does not know.

## Production monitoring as code (2026-10-20)

All resources live in [`scripts/monitoring/betterstack.json`](../../scripts/monitoring/betterstack.json).
It matches the live account as checked in the dashboard on 1 Dec 2026: ten
production monitors and all three production heartbeats (probe runner, backup,
worker poll), every one adopted by ID and running (`paused: false`).
The catalogue records each adopted ID in `availability.monitorId` and
`operations.production.*.heartbeatId`; `test_monitoring.py` fails if they drift.

| Kind | Name (`Production · …`) | Target | Check |
| --- | --- | --- | --- |
| Monitor | GAA API readiness | `https://api.barrels.gd/api/v1/utils/ready/` | keyword `"status":"ready"` |
| Monitor | Barrels ID (auth), GMS Admin, GMS weather, CAP alert hub, CMS, Events, Account health | `https://{auth,gms,weather,cap,cms,events,account}.barrels.gd/api/health` | HTTP 2xx |
| Monitor | Bookings (5279837) | `https://bookings.barrels.gd/babydoll-beauty-bar` (the storefront) | HTTP 2xx |
| Monitor | Data freshness (5326258) | `https://api.barrels.gd/api/v1/monitoring/admin/freshness/probe` | HTTP 2xx; `Authorization: Bearer` header set by hand (below) |
| Heartbeat | probe runner | `PROBE_HEARTBEAT_URL` | 5 min + 10 min grace |
| Heartbeat | verified core backup | `BACKUP_HEARTBEAT_URL` | 24 h + 2 h grace |
| Heartbeat | worker poll completion | `WORKER_HEARTBEAT_URL` (rendered as `TELEMETRY_WORKER_HEARTBEAT_URL`) | 1 min + 2 min grace |

Every monitor checks every 3 minutes, verifies TLS and alerts 14 days before
certificate expiry (`ssl_expiration`); email only (owner decision, 1 Dec 2026:
phone push needs a paid plan, so `push` is false everywhere). Ten active monitors
fill the free allowance (Free plan confirmed
9 Nov 2026): the staging pilot monitor 5014248 and the old Google test were
deleted that day, so staging availability is covered by the probe runner and its
heartbeat only, and `limitsVerified` is true. `deferred: true`
resources are validated but never created; none are declared now.
The data-freshness monitor's `Authorization: Bearer` header carries the
`MONITORING_PROBE_TOKEN` secret, so it is managed by hand in Better Stack: the
file never declares `request_headers` (a test enforces it), and the plan only
changes the settings it declares, so it never sends or overwrites the header.
`apps/web/admin` (Barrels control plane, `admin.barrels.gd`) has no Better Stack
monitor (the staff-portal monitor probes `gms.barrels.gd`); it is covered by the
probe runner and reports to the shared Sentry projects (`SENTRY_DSN_ADMIN`, rendered
from the environment's DSN secret). Babydoll (`babydoll.barrels.gd`), Commit
(`commit.barrels.gd`) and the Scanner (`scan.barrels.gd`) are Cloudflare
Pages sites without Sentry, in the service catalogue and covered by the probe runner only.
Shop Keeper, Salesbus and Janitor are in the catalogue with their staging and production
addresses and `deployment: pending`, so the probe runner skips them until each host
is live ([launch steps](../deployment.md#launch-steps-owner)); their staging hosts are
on Cloudflare Pages and are never sent the staging edge credential.

HR, Operations, Learn, the Airports Authority website, Parking and the Bishop wiki are in
the catalogue too. The probe runner checks the addresses that are open (Bishop is staging only); every
address that is not open is `deployment: pending`. When one opens, set its `deployment` to
`unverified` in the same change. Their Better Stack monitors are declared `deferred` and
paused in `betterstack.json`, because no slot is free.

`node scripts/integrations/host-coverage.mjs`, and its test, fail when a Cloudflare
address or an app folder has no service in the catalogue and no exception, when a service
has no operational owner or runbook, or when it reports no errors and gives no reason.
Runbooks and dated exceptions are in `scripts/integrations/host-coverage.json`.

**Adding a monitor (five are deferred, 1 Jan 2027):** all
ten free-plan slots are in use, and paused monitors count too. First free a
slot by deleting a monitor in Better Stack and removing it from
`betterstack.json` (the plan refuses a create that would exceed the limit).
Then declare the new monitor without an ID and with `"paused": true`, dispatch
**Monitoring provider configuration** from a production release tag with
`environment=production`, `operation=preview`, review the planned paused
`POST`, and rerun with `operation=apply`. Record the returned ID in
`betterstack.json` and the catalogue `availability.monitorId`, then unpause in
Better Stack and set `"paused": false` in the file.

**Swap (owner decision, 21 Nov 2026; done 1 Dec 2026):** GMS docs, Signal and
Elections (IDs 5237467, 5237469, 5237470) were deleted in Better Stack and gave
their slots to Bookings (storefront monitor 5279837, 22 Nov 2026), CMS (5326064)
and Events (5326073), which are created, adopted and running. The three retired
sites are covered by the probe runner only.

**1 Dec 2026 (owner decision):** the GMS dashboard (5237466) and MBIA (5237468)
monitors were removed to make room for Account health (5326212) and Data
freshness (5326258). The probe runner still checks both sites every 5 minutes.
The Barrels homepage monitor was declared deferred but never existed in the
account, so it is no longer declared.

**Secrets (production GitHub environment):** `BETTERSTACK_API_TOKEN`,
`PROBE_HEARTBEAT_URL`, `WORKER_HEARTBEAT_URL` (copy the
heartbeat URLs from Better Stack after apply; they are credentials and never live
in the repository), and `SENTRY_AUTH_TOKEN` (needs `project:releases`) for the
deploy marker. Variables: `SENTRY_ORG` (defaults to `grenmet`),
`TELEMETRY_ENABLED=true` for Redis counters, `MONITORING_DEPLOY_ENABLED=true` for
the probe runner install.

**Secret (`production-backup` GitHub environment):** `BACKUP_HEARTBEAT_URL`. The
daily `backup-database.yml` job runs in that environment and pings it as its last
step, only when all seven databases were dumped, restore-checked and uploaded.
Without the secret the job sends nothing and still passes. `monitoring-maintenance.yml`
reads a secret of the same name from the `production` environment for its own
backup run; if that workflow is ever scheduled for production, give it a separate
Better Stack heartbeat, because two jobs pinging one heartbeat hide each other's
failures.

### Server errors from the web apps

`src/instrumentation.ts` starts Sentry on each web server and reports errors that
happen before a page reaches the browser. One server process sends the same fault at
most 3 times an hour and 10 events an hour in all
(`packages/ui/src/lib/sentry-server-limit.ts`), so an API outage does not
quickly use up the monthly allowance. On Workers the limit counts per isolate, so there it
is no firm cap. The server log names the place of a fault that was not sent. Counts in
Sentry are a sign of a fault, not its size.

### Sentry releases, crons and alert rules

`deploy.yml` marks each successful core deploy in Sentry (release = commit SHA in
`grenmet-<environment>`, matching `SENTRY_RELEASE` and `NEXT_PUBLIC_RELEASE`). It
is skipped without `SENTRY_AUTH_TOKEN` and never fails a deploy.

The worker sends Sentry Cron check-ins for every scheduled job (slugs
`<environment>-worker-<job>`, e.g. `production-worker-drain-outbox`; the list is
the `MONITORED` registry in `src/worker/cron_monitor.py`, checked against the ARQ
schedule by `tests/worker/test_cron_monitor.py`) only when
`SENTRY_CRONS_ENABLED=true` reaches the worker. Each job is one Sentry cron monitor,
so check the plan's included cron monitors before turning it on. Sentry creates the
monitors from the first check-ins.

Ingest freshness: `GET /api/v1/monitoring/admin/freshness` (see
[contracts](../api/contracts.md#ingest-freshness-and-email-backlog-monitoring-22-nov-2026))
returns `healthy: true` only when every enabled ingest feed ran inside its window and
the email outbox has no stale or dead rows. It is for staff and a future staff screen,
not for an uptime monitor: it needs a signed-in superuser token, and those tokens expire
within an hour, so a monitor that sent one would alarm. Success times need
`TELEMETRY_ENABLED=true` on the worker and API (they live in Redis). The uptime monitor
uses `GET /api/v1/monitoring/admin/freshness/probe` with a bearer secret in
`MONITORING_PROBE_TOKEN` (issue #1718): HTTP 200 when healthy, 503 naming the failing
checks otherwise. Better Stack keyword `"healthy":true` also works, but a 503 alone already
alarms.

Create these alert rules in each Sentry project (`grenmet-staging`,
`grenmet-production`), email to the owner:

1. Issue alert: **a new issue is created** (filter `environment` to the project's).
2. Issue alert: **an issue changes state from resolved to unresolved** (regression).
3. Metric alert: **number of errors** above the normal hourly baseline (start at
   20 per hour; tune after a week), per project.
4. Cron monitors: **missed check-in or failure** for every `*-worker-*` monitor
   (set on each monitor's alert settings; issue threshold 2, recovery 1).
5. Optional issue alert on the message `Outbox message dead-lettered` (see below).

### Outbox dead letters and backlog

When a platform (`platform.outbox`) or Events outbox row gives up, the worker logs
one error `Outbox message dead-lettered` with `outbox`, `topic`, `outbox_id` and
`attempts` only (never payload or error text; Sentry records it as an issue) and
increments `telemetry:v1:<env>:outbox:<date>` field `<outbox>|<topic>|dead`.
`check_outbox_backlog` (every 15 minutes) writes gauges to
`telemetry:v1:<env>:outbox-backlog` (`<outbox>|dead`, `<outbox>|stale_pending`)
and logs warning `Outbox backlog above threshold` when dead rows in the last
`OUTBOX_DEAD_WINDOW_HOURS` (24) or rows overdue by `OUTBOX_STALE_MINUTES` (30)
exceed `OUTBOX_ALERT_THRESHOLD` (0). Counters need `TELEMETRY_ENABLED=true`.

## DigitalOcean host alerts

Each droplet has DigitalOcean alert policies for CPU, memory and disk (warning
and critical thresholds, sustained 5 minutes, email only); read the current
policies in the DigitalOcean dashboard. The 2 Oct 2026 pilot evidence (staging
probe snapshot and provider summary) is archived in
[`docs/archive/monitoring-evidence/`](../archive/monitoring-evidence/).

## Heartbeats and installation

Three staging heartbeats exist. The probe runner is installed on staging, scheduled every five minutes and verified **Up** in Better Stack; backup and worker heartbeats remain paused:

| Purpose | ID | Period + grace |
| --- | --- | --- |
| Secondary probe runner | 501599 | 5 + 10 minutes |
| Verified core backup | 501600 | 24 + 2 hours |
| Worker polling completion | 501601 | 1 + 2 minutes |

Copy each heartbeat URL from Better Stack into protected host/provider settings;
the URLs are credentials and are not stored in this repository. The backup hook
runs only after every required dump, upload, remote size check and completion
marker succeeds; bootstrap backups missing CMS never send success. Set
`BACKUP_HEARTBEAT_URL` on the actual scheduled backup process. The old manual
marker-age workflow is not an active scheduled monitor.

For the worker set `TELEMETRY_WORKER_HEARTBEAT_URL`. Enable request/job counters
with `TELEMETRY_ENABLED=true`, `TELEMETRY_ENVIRONMENT=staging`, and
`TELEMETRY_REDIS_URL` pointing at existing Redis. These settings must be supplied
by the deployed service; local code alone does not enable them.

The supplied `scripts/monitoring/probes.service` and `probes.timer` are host
installation templates. Set `/etc/grenmet/monitoring.conf` to environment-specific
`MONITORING_ENVIRONMENT` and `PROBE_HEARTBEAT_URL`; protect it with mode 0600 and
set the checkout path/user to the actual host installation. Install the units,
run one successful job, then enable the timer and unpause the heartbeat. Do not
run two environments against the same state file. The runner refuses redirect
responses and records every target separately. It opens state after two failures
in a row, or, once 12 checks exist (60 minutes at the runner's 5-minute timer), when
half of them failed, so a flapping connection opens once instead of once per drop.
Recovery needs four successes in a row (about 20 minutes) and at most three failures
left in the window, and is emitted once. Recovery therefore lags by about 20 minutes
compared with the earlier rule, which emitted it on the first success. The idea
comes from wis2watch ADR 0002 (MIT, wmo-raf/wis2watch); no code is copied. The heartbeat is withheld if any checked
target fails. With `PROBE_INCIDENTS_ENABLED=true`, per-target incidents open after repeated
failures and resolve once on recovery. A protected team token is required. The
runner heartbeat then tracks probe execution and incident delivery separately from
target health. Uncertain incident creation is reconciled by a persisted episode ID;
it is never blindly retried. `PROBE_MAINTENANCE` declares app-keyed UTC start/end
windows (maximum 48 hours), suppressing incident changes during maintenance.

The probe runner also runs the signed-in live API contract subset as
`api-contract-*` targets once its account is configured; see
[live contract checks](live-contract-checks.md).

The probe runner retains its new journal for 14 days and sanitized monthly
sample totals for at most 24 calendar months in the same atomic journal. No cleanup applies to old datasets. The owner installed the probe
service through SSH; CI/CD adoption is prepared below. On staging the worker and
backup heartbeats stay paused (`betterstack.json`); production's three heartbeats
are on.

## Version 1.0.0 additions to watch

These features have no separate uptime monitor: the Better Stack probes cover the
`/api/health` and readiness addresses listed in `scripts/monitoring/betterstack.json`
only. This is where a failure shows instead. Nothing here adds a new monitor.

| Feature | Where a failure shows |
| --- | --- |
| Month summary (`GET /api/v1/eregister/public/month-summary`, feeds the "Grenada in data" cards and the Climate Bulletin figures) | The route answers 503 with `{"error": "Month summary is unavailable"}` and `Cache-Control: no-store` when the eRegister database cannot be read. Otherwise it is cached for 300 seconds. Anonymous, limited to 60 requests a minute per IP. |
| Marine Forecast (kind `marine-forecast`, due 05:00 Grenada time) | The five-minute overdue sweep (`wxproducts/gms_sweeps.py`) tells the staff allowed to author it when no issue dated today is published 15 minutes after 05:00, and stops after 6 hours. Each notification is sent once per product per day. |
| Climate Bulletin (kind `climate-bulletin`, monthly, issued on the 15th) | No overdue sweep covers it. Check the issued product on the 15th; its figures come from the month summary above. |
| CAP feed validation (`apps/api/fastapi/src/cap`) | A feed URL that is not `https` on port 443 is refused with a generic 422 when saved. A feed saved on plain `http` before that rule is fetched for 14 days, then skipped; the feed's `last_error` reads `plain http no longer allowed` and the API reports `grace_expired`. Other feed problems show as `host refused`, `could not fetch` or `ingest failed` (details are in the API log, not in the response). |

## Remaining promotion gates and owner steps

The ten production monitors and the free-plan limits are settled (see
"Production monitoring as code"). What remains:

1. GA4 provider configuration and all 12 exact-origin mappings were verified on
   2026-10-05. After deployment, verify one consented synthetic page view per
   app/environment/release in Realtime, plus no collection before consent or
   after withdrawal. Consent-gated PostHog uses the run-time key (#2637).
2. Use the owner-approved shared Sentry projects with matching environment secrets.
   Verify browser/server/worker delivery and exact-release source maps; configure
   Elections in Cloudflare Pages separately. Stay within the free error quota; no upgrade
   or replay/performance collection is authorized.
3. Staging: fix the probe install (see "Known gap" below), then confirm a real
   complete backup and worker heartbeat and verify a missed heartbeat and
   recovery email.
4. Finish the marked remaining event/reporting/retention work and real-browser
   consent acceptance.

Alerts go to the owner's private mailbox. The application remains
usable with optional collection disabled. Rollback removes provider mappings;
rebuild browser bundles through the same release gates.


## CI/CD ownership and activation

The revised rollout prioritizes operations, daily staging backups and weekly isolated
restore drills. Preserve `dev → staging → main → versioned production release` and
require at least 24 hours of staging evidence before production promotion.

- `Monitoring provider configuration` previews or applies declared Better Stack
  resources from a trusted staging branch or production release tag. It adopts
  existing IDs, preserves unrelated resources, never deletes or changes billing,
  and refuses creation until account limits are verified. New resources start paused.
  Its manually dispatched `test-alert` operation opens a clearly labelled synthetic
  incident and leaves it open for email verification. After confirming the alert
  email, dispatch `resolve-test-alert` with the incident ID from the opening run.
  Resolution verifies the test name and environment before closing it. Confirm the
  recovery email separately; neither API action proves email receipt. A failed resolution requires checking the
  linked TEST ONLY incident in Better Stack.
- Deployment installs versioned probe code after application smoke checks when
  `MONITORING_DEPLOY_ENABLED=true`. It requires existing administrator privileges;
  it does not grant sudo access. A failed probe restores previous configuration.
  Existing state and journals remain in `/var/lib/grenmet-monitoring`.
  **This step does not work on staging today** (see "Known gap" below), so the
  variable is unset there.
- `Monitoring maintenance` runs daily at 02:17 UTC and restores weekly Sunday at
  04:17 UTC (GitHub runs schedules from `main`, where the workflow is).
  Its environment variable `MONITORING_REVISION` must equal the full SHA
  installed in `/opt/grenmet/monitoring-revision`; no mutable ref is accepted.
- Set `MONITORING_STORAGE_VERIFIED=true` only after checking the existing storage
  capacity, lifecycle and cost limits; both manual and scheduled jobs require it.
- Maintenance runs only from `main`, so it uses the backup environments: staging
  in `staging-backup` (the `staging` environment's branch rule refuses `main`) and
  production in `production-backup` (`production` accepts only release tags, so a
  run there was rejected before it started, #1582). Put each target's maintenance
  variables there ([inputs](launch-monitoring-inputs.md)). Production's heartbeat
  is `MAINTENANCE_HEARTBEAT_URL`, separate from the `BACKUP_HEARTBEAT_URL` that
  `backup-database.yml` pings from the same environment. Staging maintenance is
  off by the owner's decision (staging is throwaway, #648).
- Set `MONITORING_MAINTENANCE_ENABLED=true` only after a manual backup and restore
  pass, the existing Spaces lifecycle/capacity/cost are verified, and the backup
  heartbeat is ready.
- Backup, restore and deploy share environment concurrency and the existing host
  maintenance lock. The existing production backup schedule stays in place during the pilot;
  disable its old schedule before enabling the replacement production schedule.
  Scheduled runs currently select staging only; production is manual-dispatch only
  and still requires the approved installed revision and its environment secrets. Add production to the scheduled matrix in its reviewed promotion.
- Restore uses the running database's immutable local image in a dedicated container,
  no network, one CPU, a 1 GiB memory limit with no extra swap, and a bounded
  1 GiB temporary database filesystem. Larger restores fail rather than filling the
  application host; increasing this bound requires a capacity review. It requires 2 GiB available host RAM
  and free disk of at least max(5 GiB, ten times compressed dump bytes). Capacity
  shortfalls fail the drill; never resize infrastructure automatically.
- Core backups and restore manifests require all seven databases: main (which holds
  Events), WxWatch, WxProducts, janitorial, transport, eRegister and CMS. Older manifests
  fail restore acceptance; run a fresh complete backup before the drill. Only the
  existing first-provisioning CMS exception is allowed, and it never sends success.
  The legacy production workflow also includes eRegister; its CMS opt-in remains
  a deployment verification item until CMS provisioning is confirmed.
- Every required database is restored with errors fatal and application-table presence
  checked. Domain-specific representative-record checks are still pending; restoration
  evidence must not yet be called complete recovery acceptance.
- Sanitized JSON/Markdown maintenance artifacts are retained for 14 days. Dumps and
  credentials are never artifacts; temporary local backup copies are cleaned up.

Required environment secrets: `BETTERSTACK_API_TOKEN` (team scoped),
`PROBE_HEARTBEAT_URL`, `BACKUP_HEARTBEAT_URL`, `WORKER_HEARTBEAT_URL`, and the existing
`DO_SPACES_*` credentials. Inspection on 2026-10-03 confirmed staging contains all four monitoring secret
names and the existing Spaces secret names. Secret presence is verified; token
validity remains unverified until the CI provider preview succeeds. Set `TELEMETRY_ENABLED=true` separately to enable
bounded request/job counters. Provider-created resources do not prove SDK delivery.

Remaining monitoring activation gates (distinct from the staging application deployment):
provider free-account limits, credential validation, workflow publication on the default
branch, runner installation privileges, storage lifecycle/capacity,
controlled incident recovery delivery,
live per-target incident/maintenance validation and 24-hour staging observation.

### The installed probes keep their own service list

The probe runner reads the catalogue copied onto the server when it was installed,
not the one on `dev` or `main`. While the deploy does not install monitoring, an
address that is renamed or moved (`gmsdash` to `gmspro`, December 2026) is still
probed at its old name, answers with a redirect, counts as down, and stops the
runner's heartbeat. Reinstall the probes, or replace the installed catalogue, in
the same change window as any such move.

The production maintenance workflow runs only by hand, so a daily heartbeat on it
raises an incident about a day after each manual run. Pause that heartbeat until
production maintenance is scheduled.

### Known gap: staging probes and the monitoring install (2026-11-14)

Production monitoring (Better Stack) is on. On staging two things are wrong:

1. **The scheduled probes report every gated web app as down.** Staging web hosts
   sit behind the staging gate, now one Cloudflare Access gate (there is no staging
   password). The probe sends the Access service token
   (`PROBE_ACCESS_CLIENT_ID` and `PROBE_ACCESS_CLIENT_SECRET`) only when it is in the
   probe configuration on the server (`/etc/grenmet/monitoring.conf`); without it a
   probe is refused at the gate and recorded as access-gated. This is a
   monitoring fault, not an outage: the deploy smoke checks, which carry the
   token, pass.
2. **Setting `MONITORING_DEPLOY_ENABLED=true` does not fix it by itself.** The
   deploy step "Install declared monitoring after application acceptance" runs
   `sudo … scripts/monitoring/install.sh`, and fails with "sudo: a password is
   required" because the runner user has no passwordless sudo. The failed step
   also skips "Record staging-verified images" in the Staging Pipeline, which
   production promotion needs. The variable was tried on 2026-11-14 and removed
   again.

Two ways forward; the owner chooses:

- **A narrow sudoers rule for the runner user**, limited to the monitoring
  install command and nothing else. Deploys then keep the probe configuration
  current, including the gate credential. It widens what the runner user can do
  as root, so it needs a security review first (the
  [host hardening runbook](host-hardening.md) keeps the runner user out of the
  `sudo` group on purpose).
- **A one-time manual install by an administrator** on the staging server, with
  the same inputs the deploy step passes. Nothing changes for the runner user, but
  the install has to be repeated by hand whenever the probe code or its settings
  change.

Until one of these is done, leave `MONITORING_DEPLOY_ENABLED` unset on staging and
read staging probe results for gated web apps as "not measured", not as an outage.

Host monitoring scripts support Python 3.11+ (staging currently has Python 3.12).
Format them with `ruff format --isolated --target-version py311`; the API's
Python 3.14 formatter defaults can otherwise introduce incompatible exception syntax.
The standard delivery suite runs these scripts with the host `python3`.
