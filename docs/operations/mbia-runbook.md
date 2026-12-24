# MBIA (airport website) runbook

**Status:** Active guide  
**Owner:** Barrels Grenada engineering  
**Last updated:** 2026-12-09

For `apps/web/mbia`, the public Grenada Airports Authority website for Maurice Bishop
International Airport and Herbert A. Blaize Airport. GAA is the client; GAA owns its content.
Code context: `apps/web/mbia/AGENTS.md`.

## What it is

`@barrelsgd/web-mbia`: static MDX pages, a flight board (a labelled sample board unless
the live feed is on), and a contact form that posts from the browser to FastAPI. A static
export (ADR-0073, #2658); no sign-in and no database of its own.

## Where it runs

Until the cutover: DigitalOcean stack, production `mbia.barrels.gd`, staging
`mbia.staging.barrels.gd`, local port 3005, service `web-mbia` (the same `out/` served by
`serve-out.mjs`). After: Cloudflare Pages project `barrels-mbia`; the container stays one
release behind the `rollback` compose profile. Steps: [pages-cutover.md](pages-cutover.md).

## Health check

| Check | Answer |
| --- | --- |
| `GET https://mbia.barrels.gd/api/health` | `{"service":"web-mbia","status":"ok"}` (the deploy requires it) |
| Open `/` and `/flights` | Pages render; the flight board shows a "sample data" label unless live data is on |
| Submit the contact form on staging | Accepted message (see below) |

The catalogue health path for external probes is `/` (`packages/ui/src/lib/service-catalogue.json`).

## Common failures

| Symptom | Cause | Fix |
| --- | --- | --- |
| Contact form answers "Contact messages are not available right now." | The `mbia` public site is missing, inactive, or does not accept contact in the API | Production data write: the owner fixes the site record in the organisation admin, with the owner's go |
| Contact form "Verification failed" | Turnstile token missing or failed, or the site's Turnstile mode is enforcing | Check `NEXT_PUBLIC_TURNSTILE_SITE_KEY` and the site policy |
| Contact form or flight board fails only on a `*.pages.dev` preview | The preview origin is not on the API's CORS list | Expected; use the custom domain |
| Messages not emailed | The site's `contact_recipient` is unset (set in the organisation admin, not an env var) | Production data write: the owner sets it in the organisation admin, with the owner's go |
| Flight board always says sample | `FLIGHTS_OPENSKY_ENABLED` is off (default) or the API says unavailable; live data is previous-day only and TGPY only | Expected; research-use licence limits apply |
| A CSP report names `eval` on `/contact` | Zod's probe | Already handled by `src/lib/zod-csp.ts`; check it is still loaded |

## Roll back

While the `rollback` profile is on, Pages rollback is switching the `mbia` DNS record back to the
container ([pages-cutover.md](pages-cutover.md)). Application rollback is a redeploy of the previous release's images, by digest, through
the **Deploy** workflow; follow [release runbook, rollback and redeploy](release-runbook.md#rollback--redeploy).
It never undoes database migrations (see the same section). Tell the owner before and after:
production deploys need the owner's go. For an incident, start with the
[incident runbook](incident-runbook.md).
