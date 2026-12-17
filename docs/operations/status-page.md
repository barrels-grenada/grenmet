# Public status page (status.barrels.gd)

**Status:** Live at status.barrels.gd (checked 8 Dec 2026: it answers 200). The "Owner steps" below are the record of how it was set up  
**Owner:** Barrels Grenada engineering (operator: repository owner)  
**Last updated:** 2026-12-08  
**Issue:** #2198

The businesses we serve (Babydoll, GMS, GAA) cannot see whether a Barrels
service is down, so they write to us instead. A public page at
`status.barrels.gd` shows each service in plain words, with 90 days of history
and incident posts. Email subscriptions are billable on Better Stack's free
plan, so they are off (see Cost). It is item 2 of the
production-ready checklist in #2872: every app needs a component here, fed by
a real check.

The page is hosted by Better Stack, on the same account as our monitors
([analytics and monitoring](analytics-monitoring.md#production-monitoring-as-code-2026-10-20)),
so a Barrels outage cannot take the page down with it.

## Cost

Free for the page itself. Better Stack's pricing page (read 8 December 2026)
lists one status page and a custom subdomain such as `status.barrels.gd` on the
free plan. On the account itself, the status page settings (checked 8 December
2026 while setting it up) mark these as **Billable**, so they stay off unless
the owner decides to pay: "Let users subscribe to updates via e-mail and
webhook", removing the "Powered by Better Stack" footer, and custom CSS. Do not
turn on "send emails from your own domain" either: it is a paid add-on (about
USD 250 a month).

## Components

Names are what a customer would say, never an internal host or module name.
Each component is one existing production monitor from
[`scripts/monitoring/betterstack.json`](../../scripts/monitoring/betterstack.json);
no new monitor is needed. All 10 free monitor slots are in use.

| Section | Component (public name) | Better Stack resource | Why |
| --- | --- | --- | --- |
| Barrels | Core service | Monitor `Production · GAA API readiness` (5237461) | Every app needs it. When it is down, everything is. |
| Bookings | Online booking | Monitor `Production · Bookings` (5279837) | The Babydoll storefront: the page customers book on |
| Sign-in and accounts | Sign-in | Monitor `Production · Barrels ID (auth) health` (5237462) | |
| Sign-in and accounts | Your account | Monitor `Production · Account health` (5326212) | |
| Events and tickets | Events and tickets | Monitor `Production · Events health` (5326073) | |
| Weather | Weather website | Monitor `Production · GMS weather health` (5237464) | GMS's public site; added only with GMS's agreement (see "Client services") |
| Weather | Warnings website | Monitor `Production · CAP alert hub health` (5237465) | Added only with GMS's agreement. It shows whether the warnings site answers, not whether the warnings feed works (see below) |

**Limit of "Warnings website":** its monitor calls the warnings app's health
route, which answers 200 without reading the warnings feed. If the feed fails
while the app is up, the weather site shows warnings as unavailable, but this
component stays green. A component that reports warnings availability needs a
monitor on the warnings feed itself, which needs a free monitor slot. Until then
the public name says "website" on purpose.

Not shown, on purpose:

- **Data freshness, backup, worker, CMS and staff portal checks.** They are
  internal: a customer cannot act on them, a public page should not advertise
  a staff-only service (the GMS and GMS Admin), and the data-freshness
  monitor carries a secret header. They keep alerting the owner as before.
- **Probe runner heartbeat.** It goes on "Sign-in" (or the `api-contract-*`
  incidents are shown) once the live signed-in checks are switched on
  ([live contract checks](live-contract-checks.md), #2927). Until then it would
  report on probes no customer uses.
- **Company site (barrels.gd).** It has no monitor, and no free slot is left. It
  is a static site on Cloudflare Pages, so it rarely fails on its own. Add it
  when a slot frees (see "Adding a monitor" in
  [analytics and monitoring](analytics-monitoring.md)).

## Owner steps (about 20 minutes, with the agent in Chrome)

Signed in to Better Stack as the owner:

1. **Billing:** confirm the free plan's status page limits (one page,
   custom subdomain; subscriptions are billable, see Cost). Then **Uptime → Status pages → Create status page.** Company name `Barrels
   Grenada`. Subdomain: any free `*.betteruptime.com` name for now. Public, no
   password.
2. **Structure:** add the sections and components exactly as in the table
   above, using the public names, in that order. Add the **Weather** section
   only after the GMS contact has agreed to it (see "Client services"); until
   then the page shows the other sections. Show history for 90 days.
   Leave "Show response times" off: our numbers are not a promise.
3. **Look:** the Barrels logo from `apps/web/barrels/brand/`, a link back to
   `https://barrels.gd`, timezone `America/Grenada`.
4. **Automatic reports:** turn on **automatic status page updates**
   (`automatic_reports` in Better Stack's API, off by default), so that a monitor
   failure opens a report on the page without anyone writing it. Leave
   subscriptions (email, webhook; billable), SMS and Slack off.
5. **Custom domain:** set `status.barrels.gd`. Better Stack then shows a DNS
   record (a CNAME). Add it in Cloudflare (zone `barrels.gd`) as **DNS only**
   (grey cloud). **Never proxy it** (orange cloud): Better Stack issues its
   certificate only for a DNS-only record, and a proxied record would pass
   through the zone's origin-header rule, sending the origin secret to Better
   Stack. `status` is not in the origin-header host list (`PRIVATE_HOSTS` in
   `scripts/production/cloudflare_rulesets.py`, removed 9 Dec 2026, #3054).
   If the Better Stack page is ever removed, delete this CNAME the same day,
   so nobody else can claim the name on Better Stack.
6. **Check:** open `https://status.barrels.gd` in a private window. It shows
   every component as operational, with a valid certificate.
7. **Record:** write the status page ID in this page under "Live settings", and
   tell the agent. The agent then does the follow-ups below.

Staging gets no status page (staging is throwaway). Since `status` left the
Traefik `unused-planned` router, `status.staging.barrels.gd` has no router or
certificate on the origin; it gets the edge redirect again once it leaves the
Cloudflare Redirect Rule allowlist (#3054).

## After it is live (agent, one pull request; done 8 Dec 2026, #2198)

- Add a "Status" link to the barrels.gd footer (`apps/web/barrels/partials/site-footer.html`)
  and the Bookings storefront footer (`apps/web/bookings/src/app/[slug]/layout.tsx`).
- `docs/ports.md` and `docs/deployment.md`: `status.barrels.gd` becomes "Better
  Stack hosted"; port 3021 is no longer reserved.
- Remove `status.${BASE_DOMAIN}` from the Traefik `unused-planned` router in
  `infra/docker/docker-compose.deploy.yml`. The router already gives it its own
  certificate, so the switch cannot break the other hosts' renewals meanwhile.
- Tick checklist item 2 in #2872 for each app with a component.

## Posting an incident

A component turns red on the page by itself when its monitor fails, and green
when the monitor recovers (Better Stack's behaviour for monitors linked to a
status page; check it on the first real incident). With automatic reports on
(owner step 4), a monitor failure also opens a report on the page and emails
subscribers (if subscriptions are ever paid for), not only turns the component
red. A person adds the words, or edits the automatic report. The
roles and severity levels are in the [incident runbook](incident-runbook.md).

**Who posts:** whoever is handling the incident (today, the owner). An agent
may draft the text but never posts it.

**When:**

- A P1 or P2 that customers can notice: a first post within 15 minutes of
  knowing, then an update at least every hour until it is fixed.
- A P3 that affects one component for more than 15 minutes: one post when it
  starts and one when it ends.
- Planned work that takes a component down: a maintenance notice at least one
  day ahead.

**Client services:** the Weather components are GMS's services, which Barrels
runs for them (ADR-0033). The incident runbook gives public communication
about them to the client sponsor. Better Stack's automatic status changes and
subscriber emails (if they are ever paid for) are public communication, so the Weather section
goes on the page only after the GMS contact agrees to that automatic
behaviour (owner step 2). After that, agree the wording of any written Weather
post with the GMS contact first. During an active hazard, GMS's own backup channels come first
([cybersecurity continuity](cybersecurity-continuity.md#8-backup-dissemination-channels)).

**Rules for the words:** say what people cannot do, since when, and when the
next update comes. No internal names (hosts, modules, vendors, error codes),
no guesses about the cause, no personal data, and never name a business or
person affected.

**Templates:**

- Investigating: "Some people cannot `<book online / sign in / open their
  tickets / see the weather website>` since `<time>` (Grenada time). We are
  looking into it. Next update by `<time>`."
- Identified: "We have found the cause and are fixing it. `<What still does not
  work>`. Next update by `<time>`."
- Monitoring: "A fix is in place and `<service>` is working again. We are
  watching it closely."
- Resolved: "`<Service>` has worked normally since `<time>`. Between `<start>`
  and `<end>`, `<what people could not do>`. We are sorry for the trouble."
- Maintenance: "`<Service>` will be unavailable on `<date>` from `<start>` to
  `<end>` (Grenada time) while we `<upgrade / move>` it."

**Closing:** automatic recovery closes automatic reports: Better Stack resolves
a report about 3 minutes after its monitor recovers (a 180 second recovery
period), before the 20-minute rule below. The 20-minute rule applies only to
incidents a person wrote: resolve one only after the monitor has been green for
20 minutes (our rule, the same quiet period the probe runner uses before it
closes an incident). To hold an automatic report open that long, edit its
update, then post Resolved by hand. Within 5 working days, link the incident review (see "After the
incident" in the [incident runbook](incident-runbook.md#after-the-incident)).

## Live settings

- Live since 8 Dec 2026 at `https://status.barrels.gd`.
- Better Stack status page ID: 282268.
- DNS: `status` CNAME to `statuspage.betteruptime.com` in the barrels.gd zone, DNS only (not proxied).
