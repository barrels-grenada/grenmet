# Elections Grenada runbook

**Status:** Active guide  
**Owner:** Barrels Grenada engineering  
**Last updated:** 2026-12-09

For `apps/web/elections`, Elections Grenada, an independent Barrels Grenada project on
Grenada's elections. It is not a GAA or GMS service. Code context:
`apps/web/elections/AGENTS.md`; deployment settings: [Elections deployment guide](../web/elections-deployment.md).

## What it is

`@barrelsgd/web-elections`, a static export (`output: "export"`) built from checked-in JSON.
No server, database or sign-in at run time. Without analytics consent the site sets no cookies (the consent choice is kept in local storage); after a visitor accepts analytics in production, GA4 starts and sets its own first-party cookies.

## Where it runs

Cloudflare Pages (not the DigitalOcean stack), production only: `elections.barrels.gd`
([deployment](../deployment.md)). Local port 3007. There is no staging host; pull requests
get Pages branch previews.

## Health check

The app is static, so there is no server health route. Check that the pages answer:
`https://elections.barrels.gd/`, `/2026`, `/results`, `/atlas-data.json`. The deployment
guide lists `/api/health` in its first-time checks, but the app has no such route
today; treat that as a document error until it is settled.

## Common failures

| Symptom | Cause | Fix |
| --- | --- | --- |
| Build fails on data | `pnpm build` checks data fingerprints; derived data or CSV exports were edited by hand | Edit `src/data/source/`, run `pnpm data:build` and `pnpm data:check`; never edit `src/data/derived/` |
| Host answers 302 to `https://barrels.gd/` | Host missing from the Cloudflare "Unbuilt and unknown hosts" allowlist | See [deployment](../deployment.md), "Unbuilt and unknown hosts" |
| Domain not found or certificate error | The Pages custom domain or DNS record for `elections` is wrong | Check the Pages project domain and the zone record |
| Share previews point at `localhost:3007` | `NEXT_PUBLIC_SITE_URL` not set in the Pages build variables | The owner sets it to `https://elections.barrels.gd` and rebuilds, with the owner's go |
| No errors reach Sentry | No DSN in the Pages build variables | Not switched on yet. The owner sets `NEXT_PUBLIC_SENTRY_DSN` and rebuilds ([steps](../web/elections-deployment.md#error-reporting)) |

## Roll back

Roll back in the Cloudflare Pages project: open the Elections project, Deployments, and
promote the previous good production deployment. No Docker release, migration or database
is involved ([deployment guide](../web/elections-deployment.md), "Domain and verification").
Tell the owner before and after: production deploys need the owner's go. Record the deployed commit and result afterwards.
