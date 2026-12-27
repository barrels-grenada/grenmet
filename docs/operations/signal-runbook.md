# Signal runbook

**Status:** Active guide  
**Owner:** Barrels Grenada engineering  
**Last updated:** 2026-12-27  

For `apps/web/signal`, Grenada Signal, the free news and entertainment publication.
Code context: `apps/web/signal/AGENTS.md`.

## What it is

`@barrelsgd/web-signal`: repository MDX compiled by Content Collections (no database, no
CMS yet), a newsletter sign-up form that posts from the browser to FastAPI
(`POST /api/v1/subscriptions`), and consent-gated PostHog analytics. A static export
(ADR-0073, #2658); no sign-in (owner decision, 30 Nov 2026).

## Where it runs

Cloudflare Pages: production `signal.barrels.gd` (project `barrels-signal`, since 27 Dec 2026),
staging `signal.staging.barrels.gd` (`barrels-signal-staging`), local port 3004. The
DigitalOcean service `web-signal` (the same `out/` served by `serve-out.mjs`) stays one release
behind the `rollback` compose profile. Steps: [pages-cutover.md](pages-cutover.md).

## Health check

| Check | Answer |
| --- | --- |
| `GET https://signal.barrels.gd/api/health` | `{"service":"web-signal","status":"ok"}` |
| Open `/` | The dated Daily Signal front page |
| `/about#newsletter` | The sign-up form renders |

## Common failures

| Symptom | Cause | Fix |
| --- | --- | --- |
| Sign-up says "Too many attempts" | FastAPI rate limit (429) | Wait a minute |
| Sign-up says "Verification failed" | Turnstile token missing or invalid (400) | Reload and retry; check the Turnstile keys |
| Confirmation link goes to "invalid" | The link redirects to `/subscribe/status?result=invalid` | Request a new link |
| Sign-up fails only on a `*.pages.dev` preview | The preview origin is not on the API's CORS list | Expected; use the custom domain |
| Build or tests fail on missing content module | Content Collections must build first | `content-collections build` (the `build` and `test` scripts do it) |
| Search returns nothing | Search is browser-local; it needs JavaScript | Expected without scripts |

## Roll back

Pages serves this site. For a bad page, open the `barrels-signal` project in Cloudflare, Deployments,
"Rollback to this deployment". If Pages itself is the problem and the `rollback` profile is on,
follow the [way back to the container](pages-cutover.md#rollback): delete the `signal` `CNAME`, then
remove the custom domain from the project.
A redeploy of the previous release's images through the **Deploy** workflow
([release runbook](release-runbook.md#rollback--redeploy)) changes the API and the container, not
the site on Pages. It never undoes database migrations (see the same section). Tell the owner before and after:
production deploys need the owner's go. For an incident, start with the
[incident runbook](incident-runbook.md).

Content is in the repository, so reverting the content commit and shipping the next release
also restores it.
