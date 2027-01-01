# GMS Pro runbook

**Status:** Active guide  
**Owner:** Barrels Grenada engineering  
**Last updated:** 2026-12-23

GMS Pro lives in `apps/web/gmsdash`. See the [app guidance](../../apps/web/gmsdash/AGENTS.md)
and [model guidance API](../../apps/api/fastapi/src/models_guidance/AGENTS.md).

## What it is

Sign-in is required to read weather in the app. The sign-in screen links to
the public weather site's `/alerts` page. The shell and home share one
`/models/organisations` lookup per request to determine access. A 401 here
returns to the sign-in retry page.

- **Basic** includes everyone without an entitled membership, including people
  with no organisation. Overview and Access are the only navigation entries.
  The server reads `/api/cap/warnings` and `/api/v1/wxproducts/public/forecast`
  in parallel without credentials or caching. Each has a three-second timeout.
  Warnings link to their official text. Only actual warnings count towards
  `activeCount`, so Exercise and Test messages keep their labels even at zero.
  The forecast uses the first period selected by GMS, with issue and validity
  times in Grenada. An expired forecast loses its text.
- **Pro** opens the overview for the first entitled organisation, even when
  another membership comes first. It shows TGPY conditions, warnings, model
  guidance, the TAF and organisations. Aviation and Meteogram remain available.
  The staging journey checks the Warnings panel for its empty message or a warning card.
  Access requests and their status stay on `/access`.

The browser tracks age and expiry without polling. After five minutes on
either home, Aviation or Meteogram, use Refresh to read again.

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
| Only Overview and Access appear | No organisation has the `gmsdash` entitlement | An owner or admin can request it on `/access` for GMS staff to review |
| Warnings or forecast unavailable | The public read failed or the data is incomplete | Follow the link to the weather website and check the affected feed. Never infer an all-clear from an outage. |
| Meteogram is empty or old | The worker fetch is off or failing | Check `MODELS_GUIDANCE_ENABLED` and the worker logs |

## Roll back

Application rollback is a redeploy of the previous release's images, by digest, through
the **Deploy** workflow; follow [release runbook, rollback and redeploy](release-runbook.md#rollback--redeploy).
It never undoes database migrations (see the same section). Tell the owner before and after:
production deploys need the owner's go. For an incident, start with the
[incident runbook](incident-runbook.md).
