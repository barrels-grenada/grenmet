# Admin (Barrels staff console) runbook

**Status:** Active guide  
**Owner:** Barrels Grenada engineering  
**Last updated:** 2026-12-09

For `apps/web/admin`, the Barrels staff and superuser console. It is not the GMS/GAA
portal (`apps/web/gaa-admin`, `gms.barrels.gd`). Code context: `apps/web/admin/AGENTS.md`.

## What it is

`@barrelsgd/web-admin`. Barrels staff only: organisations (verify, suspend, entitlements,
members), moderation, bookings listings, Scanner and Parking access and similar. It proxies to FastAPI
server-side with the session's access token. Sensitive writes need step-up
(ADR-0070).

## Where it runs

DigitalOcean stack: production `admin.barrels.gd`, staging `admin.staging.barrels.gd`,
local port 3012. Production is also behind Cloudflare Access: reach it through the
Access sign-in first ([Cloudflare proxy runbook](cloudflare-proxy.md), HSTS note), then
the Barrels sign-in on auth.

## Health check

| Check | Answer |
| --- | --- |
| `GET /api/health` on the admin host | `{"service":"web-admin","status":"ok"}` (from outside, Access may answer first; test from staging or the server) |
| `GET https://api.barrels.gd/api/v1/utils/ready/` | `{"status":"ready"}` |

## Common failures

| Symptom | Cause | Fix |
| --- | --- | --- |
| "Barrels staff only" after sign-in | The account is not admitted. With the `admin-console-roles` flag off only superusers are; with it on, any holder of `app.barrels-admin.access` is | Flag off: superuser access only, through the owner's process ([superuser invitations](superuser-invitations.md)). Flag on: a console-only account needs a console role such as `console-staff` (`console-auditor` is the read-only one, for the automated staging checks) (ADR-0070: a superuser grants roles), not superuser status; use superuser invitations only when superuser access is intended |
| `/auth/callback` answers 503 | `BARRELS_ADMIN_SSO_CLIENT_SECRET` empty or different from the API's (empty also leaves the app out of single sign-on) | The owner sets the same value on both, with the owner's go ([env](../env.md)) |
| Page returns with `?notice=step-up-required` | A write needs fresh step-up | Complete the step-up prompt and repeat |
| Approve or reject answers `mfa` | The superuser has no second step | Enrol one on the account page. Enrolment ends the person's other sessions, including the admin one: reopen admin and sign in with the second step, then repeat the action |
| Cannot reach the host at all | Cloudflare Access policy, not the app | Check the Access application in Cloudflare |

## Roll back

Application rollback is a redeploy of the previous release's images, by digest, through
the **Deploy** workflow; follow [release runbook, rollback and redeploy](release-runbook.md#rollback--redeploy).
It never undoes database migrations (see the same section). Tell the owner before and after:
production deploys need the owner's go. For an incident, start with the
[incident runbook](incident-runbook.md).

**Before any API rollback below the admin-console-roles release**, revoke dormant
`barrels-admin` sessions first, exactly as the release runbook's
"Rolling back across the admin console roles flag" paragraph says.
