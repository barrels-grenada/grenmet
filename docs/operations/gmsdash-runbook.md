# GMS Pro runbook

**Status:** Active guide  
**Owner:** Barrels Grenada engineering  
**Last updated:** 2026-12-09

For `apps/web/gmsdash`, GMS Pro: point meteograms from raw ECMWF IFS, ECMWF AIFS and
NOAA GFS model runs for entitled organisations. Code context: `apps/web/gmsdash/AGENTS.md`;
backend: `apps/api/fastapi/src/models_guidance/AGENTS.md`.

## What it is

`@barrelsgd/web-gmsdash` renders official products and raw model guidance
separately on the server. For organisations with the `gmsdash` entitlement,
the overview (`/`), `/aviation` and `/meteogram` refresh every minute while
visible and on return to the tab. The page first asks `/api/refresh-check`,
which answers 204, or 503 while the API is down. If that check fails, or no new
page comes within 15 seconds, the old page stays with a notice that the weather
and observation ages may be out of date, and it tries again a minute later.
The access form (`/access`) does not refresh. GMS staff approve access.

## Where it runs

DigitalOcean stack: production `gmspro.barrels.gd`, staging `gmspro.staging.barrels.gd` (the old `gmsdash.*` hosts answer a permanent 301 to the same path on `gmspro.*`, kept at least 90 days, #4264),
local port 3013. Service `web-gmsdash`. Model downloads run in the worker, which fetches
only when `MODELS_GUIDANCE_ENABLED=true` on the worker.

## Health check

| Check | Answer |
| --- | --- |
| `GET https://gmspro.barrels.gd/api/health` | `{"service":"web-gmsdash","status":"ok"}` |
| Open `/` signed out | The explainer page (public) |
| `GET https://api.barrels.gd/api/v1/utils/ready/` | `{"status":"ready"}` |

## Common failures

| Symptom | Cause | Fix |
| --- | --- | --- |
| `/auth/callback` answers 503, nobody can sign in | `GMSDASH_SSO_CLIENT_SECRET` empty or not equal to the API's | The owner sets the same value on both, with the owner's go ([env](../env.md)); empty keeps sign-in off by design |
| "Sign-in did not finish" on the page | A failed hand-off (`?sign_in=expired`); the page stays put to avoid a redirect loop | Try again from `/signin`; check the secret and `GMSDASH_APP_URL` |
| Signed in but no data, "no access" notice | The organisation has no approved `gmsdash` entitlement | Owner or admin requests it on `/access`; GMS staff approve (`gmsdash.access.review`) |
| Meteogram is empty or old | The worker fetch is off or failing | Check `MODELS_GUIDANCE_ENABLED` and the worker logs |

## Roll back

Application rollback is a redeploy of the previous release's images, by digest, through
the **Deploy** workflow; follow [release runbook, rollback and redeploy](release-runbook.md#rollback--redeploy).
It never undoes database migrations (see the same section). Tell the owner before and after:
production deploys need the owner's go. For an incident, start with the
[incident runbook](incident-runbook.md).
