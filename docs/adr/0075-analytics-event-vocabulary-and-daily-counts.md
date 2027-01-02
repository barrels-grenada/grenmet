# ADR-0075: Analytics: one event vocabulary and a daily-count first-party store

## Status

Accepted 15 December 2026 (#2704): the owner answered the four open questions
and added seven further decisions (section "Decisions (15 Dec 2026)"). It
supersedes ADR-0045 (analytics stays on free external tools; first-party
analytics deferred). Uses ADR-0033 (data ownership), ADR-0037 (monitoring
vendors), ADR-0044 (organisation-scoped permissions) and ADR-0072 (Barrels ID)
and changes none of them. Where this section differs from the earlier text
(identity, consent, PostHog mode, retention, the GAA and GMS totals), the
decisions section wins. ADR-0072 is amended on one point: analytics identity
uses the Barrels user ID. Stories: Sprint 4 milestone, under the R1 epic (#3969).

## Context

Owner direction, 5 December 2026: collect as much as is useful, because
Barrels is a data and AI company. Two things stand in the way.

- **Two event lists disagree.** The consent-gated list
  (`packages/ui/src/lib/analytics-policy.ts`) sends `page_viewed` after Accept;
  the cookie-free funnels (`packages/ui/src/lib/funnel-analytics.ts`) send
  `page_view` without a prompt. Nothing outside the browser knows either list.
- **There is no first-party store.** ADR-0045 deferred one. So a business
  cannot see its own numbers, Barrels cannot see totals across products, and
  every figure depends on a vendor's retention.

Constraints already decided: staging never collects; one account per person,
clients separate by default, and Barrels sees anonymous totals unless a client
opts in (owner, 5 December 2026, #2732, as in ADR-0074). GAA and GMS
separation is technical only (a separate PostHog project, Operating Plan,
4 December 2026, #2672); their rows count in Barrels' totals (decision 2).

## Evidence

- **Facts (high, before this decision):** PostHog starts after Accept only on Events and Signal, with
  no autocapture, no session replay and no person profiles
  (`docs/operations/analytics-monitoring.md`). Google Analytics 4 (GA4) runs
  behind consent on seven production sites. The weather site and the site of
  Maurice Bishop International Airport (MBIA), GAA's and GMS's sites, get no
  PostHog key. Consent lasts 183 days, and Global Privacy Control (GPC) or Do
  Not Track (DNT) count as Decline.
- **Facts (high, before this decision):** the PostHog project discards client IP (internet protocol)
  addresses since 5 December 2026 (owner setting). PostHog still sees the
  address on the connection; it does not store it.
- **Facts (high, before this decision):** the API has audit and state-change tables (for example
  `BookingEvent`) but no page-view, funnel or event table. `ContactConsent`
  (`src/contacts/models.py`) is an append-only record of consent changes.
- **Interpretation (best practice):** counts per day answer most business
  questions and hold no personal data, so they can be kept long and shared
  safely; individual events are what need consent and short retention.
- **Uncertainty:** whether counting a visitor who declines is enough for the
  business questions. Decision 1 settles it; it changes slice 4, not the rest.

## Options considered

| Option | Gain | Cost or risk | Chosen |
| --- | --- | --- | --- |
| A. Keep ADR-0045: external tools only | Nothing to build | No server truth, no per-business numbers, vendor holds everything | No |
| B. The deferred design: raw events, visitor hashes, 25-month rollups | Full detail in-house | Public ingest and hashing first; the riskiest parts before any value | No |
| C. Self-hosted Umami or Plausible | Data in-house | A new service to run; still blind to bookings and orders | No |
| D. One vocabulary, PostHog for cookieless counts and identified events, a daily-count store (this record) | Server truth, client separation, per-business dashboards, a stable feed for Bishop (ADR-0074), no IPs stored | Small new schema and two permission keys | Yes |

## Decision

### 1. One vocabulary

The list of events is defined once, in Python (`src/analytics/vocabulary.py`),
and published in the API description (OpenAPI). The browser lists stay where
they are and a parity test fails when they drift from the Python list.
`page_view` is renamed `page_viewed`.

Every event carries the same wrapper:

| Field | Meaning |
| --- | --- |
| `app` | App key from the app registry |
| `environment` | Always `production`; anything else is dropped |
| `release` | Deployed release tag |
| `schema_version` | Vocabulary version |
| `occurred_at` | Time of the event, in Coordinated Universal Time (UTC) |

Each event has its own reviewed list of properties (section, organisation
slug, service or listing id, page name, step). Unknown names and properties
are rejected.

**Never sent, by any path:** name, email, phone number, IP address, free text
(search terms, form values, messages), and the real URL, path, query string
or fragment of the page. The one URL-shaped value is the constructed GA4
`page_location` (`packages/ui/src/lib/google-analytics.ts`): the app's origin
plus the reviewed `section` value, nothing else. GA4 derives `page_path` from
it, so both carry only the origin and an allowlisted section name (never an
id, query or fragment), and `page_referrer` is empty. Raw page URLs are never
sent to GA4 or PostHog.

**Identity:** cookieless counting stores nothing in the browser. At sign-in,
when analytics is accepted, `identify()` links events to the Barrels user ID,
one profile across apps (decision 6). Analytics is accepted by default
outside the EU and UK; EU and UK visitors start on denied. Never the email.
Anonymous events carry no identifier and are not personal.

**No events at all:** HR, payroll, health, eRegister and the CAP desk, and
behavioural events on anything aimed at children under 13.

### 2. PostHog: cookieless counts and identified events

PostHog is the tool for individual events. It may receive exactly: the event
name, the wrapper fields, that event's allowed properties and, after sign-in
with analytics accepted, the Barrels user ID through `identify()`.
Cookieless counting runs for everyone, including visitors who send Global
Privacy Control (GPC) or Do Not Track (DNT): no identifier is stored in the
browser and the IP address is dropped. GPC or DNT only turn off identified
linking (`identify()`) and GA4 cookies. Autocapture, session replay and
person profiles for anonymous visitors stay off; replay is a separate later
decision.

Built 1 January 2027 for the Events and Signal public pages. A visitor who has
not accepted sends page views only (`$pageview`, `$pageleave`, `page_viewed`),
with the browser type, host and time zone PostHog needs for its one-day hash.
A Decline does not lapse (an Accept does, after six months), and the EU list
includes the territories Cloudflare reports under their own codes (2 January
2027). A signed-in Events member is identified under the same choice as anyone else, except one whose recorded date of birth says under 13, who is only counted (ADR-0085 section 5, amended 2 January 2027). Iceland, Liechtenstein and
Norway start declined too: where this record says "EU and UK" for the starting
choice, read "EEA and UK".

PostHog's Web analytics screen counts only its own `$pageview` and
`$pageleave` events, so the consent provider sends them too (1 January 2027).
Their address is the constructed one above (origin plus reviewed section), with
the SDK's random `$session_id` and `$window_id`. No referrer, device or
location is sent.

IP rule: the PostHog project discards client IPs (since 5 December 2026) and
location lookup stays disabled (`$geoip_disable`). Any new PostHog project
must have the same setting before it gets a key.

### 3. The daily-count store

Table `analytics.daily_count`, one row per day, app, event, one dimension
(name and value), organisation and source, with a count. Sources: `server`
(nightly rollup from service tables: booking business events, completed orders,
RSVPs and completed sign-ups), `posthog` (daily totals pulled from PostHog) and
later `ingest` (slice 4).
Rows are upserted on that key, so a rerun is safe.

- **No personal data:** no device id, user reference, account id, IP or
  visitor hash. Dimension values come from the reviewed property list.
- **Retention:** kept indefinitely (decision 3).
- **Small counts:** Barrels' owner sees exact small counts; every other view
  merges a count under 5 into "other".
- **PostHog attribution (slice 3):** today `order_completed` carries neither an
  organisation nor a listing, so a PostHog total cannot be assigned to an
  organiser. Before slice 3 pulls anything, the vocabulary gains an opaque
  organisation reference property (reviewed list, no personal data) on events
  that belong to a business. A PostHog total from the Barrels project without that property is stored
  as `unattributed`, never shown to a business and never reassigned
  afterwards, so historical events stay unattributed. Unattributed totals are
  excluded from Barrels' own rows, totals and dashboards: they can include
  events-organiser orders and anonymous visits that are not Barrels' own. Business order counts
  come from the `server` source, which knows the owner.
  GAA and GMS totals come from their own PostHog projects (one per data
  controller, slice 3) and are mapped to that controller's organisation
  before this fallback applies. They are never folded into the Barrels
  fallback, the Barrels total or any Barrels-wide aggregate, and stay scoped
  to their own property and data owner (ADR-0033, section 5).

### 4. Sharing and organisation separation

Each row belongs to one organisation: the business it describes, or Barrels
for its own sites.

| Who | Sees |
| --- | --- |
| A business (organisation-bound key `analytics.view`, ADR-0044) | Its own rows only |
| Barrels staff (global key `analytics.read`) | Totals across organisations without names; a named organisation only with a live sharing grant |
| GAA and GMS | Their own rows, like any organisation (section 5) |

No subtraction: a total must not let a grant holder work out another
organisation's exact count. A Barrels total cell (day range, app, event,
dimension) is returned only when at least 5 organisations contribute to it,
otherwise it is withheld. Where one or more named organisations are also shown for the
same cell (including every live sharing grant that covers it), the grantees
together could narrow the remainder, so the total is withheld unless at least
5 organisations that are neither named nor granted contribute. The threshold of 5 is a proposal for the owner,
like the small-count rule in section 3.

The default is no sharing. A client opts in through `analytics.sharing_grant`,
append-only like `ContactConsent`: each grant and revocation is a new row
with who recorded it and when, and an audit entry. Revoking stops named access
at once. Both key names are proposals for the owner (`src/auth/permissions.py`
is owner-reviewed).

### 5. GAA and GMS

Every app is tracked, including GAA and GMS, the weather site and MBIA. Their
rows carry their own organisation (ADR-0033 still applies: they own their
data and Barrels processes it) and are included in Barrels' totals like any
other organisation. They may keep their own PostHog project, one per data
controller; that is a technical separation of data, not an exclusion from
the totals. Counts from the weather and operations databases are computed
there; only the count is copied.

### 6. Slice order

| # | Slice | Risk |
| --- | --- | --- |
| 0 | This record, the Python vocabulary and parity test, `page_view` renamed `page_viewed` | standard |
| 1 | `analytics` schema (additive migration) and the nightly server rollup | high |
| 2 | Sharing grants, organisation and admin read routes, the two permission keys | high |
| 3 | Worker pulls daily PostHog totals, one project per data controller | standard |
| 4 | Cookie-free public ingest endpoint: rate limit, origin allowlist, IP never stored | high |
| 5 | Dashboards in admin, Studio and the organiser console | standard |
| 6 | Identified events kept about 24 months and erased with the account; daily totals kept indefinitely (later) | high |

GA4 stays as it is; switching it off is decided once the first-party counts
are trusted.

## Decisions (15 Dec 2026)

1. **Counting continues for visitors who decline.** PostHog runs cookieless
   and counts everyone: no identifier is stored in the browser and the IP
   address is dropped. This includes visitors who send GPC or DNT.
2. **GAA and GMS apps are tracked like every other app.** Their rows carry
   their own organisation (ADR-0033) and are included in Barrels' totals.
3. **Retention.** Daily totals are kept indefinitely. Identified per-person
   events are kept for 24 months, and account deletion erases them. Small
   counts (under 5) are visible to Barrels' owner only.
4. **Client dashboards switch on with the owner role.** Each organisation's
   owner role turns on its client dashboard. Barrels staff do this for GAA,
   with a reference to the agreement.
5. **Consent.** A popup for everyone: one small, simple accept or deny
   notice that we track, using Shopify-style purposes (analytics, marketing,
   personalisation). EU and UK visitors, detected by the Cloudflare country
   header, start on denied; elsewhere analytics starts accepted. GA4 cookies
   and identified linking follow the choice. Cookieless counting always runs.
6. **Identity.** `identify()` is called only at sign-in, with the Barrels user
   ID and never the email, one profile across apps, when analytics is
   accepted. Logout resets the identity.
7. **Business events and the headline metric.** Each app has a named list of
   business events in the vocabulary. The headline metric per app is
   retention state: new, current, at-risk, dormant and resurrected.
8. **Client dashboards** are built from Postgres totals scoped to the
   organisation, with export, and never show one visitor's browsing trail.
9. **Personalisation** is only for signed-in users, with an off switch in
   Account.
10. **Transparency.** Barrels publishes a statement that it never sells
    personal data, and the subprocessor list (issue #3998).
11. **Sentry stays free of personal data.** ADR-0037 is unchanged.
12. **Consent region default** (as built in #4014). Analytics are accepted
    by default outside the EU and UK. The server decides from the
    `cf-ipcountry` header; a missing, `XX` or `T1` value counts as declined.
    Global Privacy Control, Do Not Track and a saved decline always win. The
    default is never stored as a choice. Apps that collect (events, signal)
    must pass `regionDefault` deliberately.

Still for the owner, not assumed here: the two permission keys, the public
ingest endpoint and the no-sharing default. Owner tasks: a PostHog personal
API key as a production secret (slice 3) and the separate GAA and GMS PostHog
project.

## Consequences

- Easier: each business gets its own numbers from server truth; Barrels gets
  totals without holding personal data; Bishop gets a stable feed.
- Harder: a new schema, worker jobs and two keys to secure; a parity test to
  keep the Python and browser lists in step.
- Forbidden: personal fields in counts, IP storage anywhere, and collection
  on staging.
- Identified events (Barrels user ID) sit in PostHog; account deletion erases
  them.
- `docs/exec-plans/first-party-analytics-design.md` stays as background for
  slice 4; its raw-event and visitor-hash parts are not adopted.
