# Domain configuration handoff

**Status:** Active reference  
**Owner:** Barrels Grenada engineering  
**Last updated:** 2026-12-11  

Initially checked 2 October 2026; HTTPS rechecked 5 October 2026. Cloudflare hosts DNS for `barrels.gd` and
`eugine.me`. This document records live settings, not a request to redeploy the
DigitalOcean applications.

## Completed

- Both zones: Full (strict) SSL, minimum TLS 1.2, Always Use HTTPS enabled (barrels.gd read on 7 Dec 2026; the ACME challenge path is not redirected, see the proxy runbook).
  Production has been behind the Cloudflare proxy since 17 November 2026
  (`CLOUDFLARE_PROXY_ENABLED=true`); the origin firewall was applied on 18 Nov 2026 (only Cloudflare's ranges reach 80/443). HSTS preload was not enabled.
- DNSSEC signing enabled on both zones. The registrar DS record is published for `eugine.me` (validates in public DNS, 11 Dec 2026) and still missing for `barrels.gd` (#2942).
- Removed obsolete apex NS records `ns1.onlydomains.com`, `ns2.onlydomains.com`,
  and `ns3.onlydomains.com` from the Cloudflare `barrels.gd` zone after public
  delegation confirmed `asa.ns.cloudflare.com` and `kipp.ns.cloudflare.com`.
- Vercel's existing `eugine.me` redirect to `www.eugine.me` now uses HTTP 308.
- Barrels homepage and Elections have valid public HTTPS. The homepage's `www`
  alias redirects permanently to `barrels.gd`.

## Owner: finish DNSSEC at each registrar

Add a **DS record at the domain registrar**, not a TXT/DS record in the
Cloudflare DNS record editor. Keep the existing Cloudflare nameservers.

Both domains use key tag **2371**, algorithm **13 (ECDSAP256SHA256)**, and digest
type **2 (SHA-256)**. The digests differ:

| Domain | DS digest |
| --- | --- |
| `barrels.gd` | `D4C253E114A2162AC9ADBAF3EB1471B98A7FB5B0EB3C08CCA257F735285BDD39` |
| `eugine.me` | `6DCC823F5E9A5F7C141B3788F9E4F46E053A0B22350634D751A855695AFAE1A3` |

These are public DNS values, not secrets. Re-read Cloudflare's DNSSEC panel if
signing is subsequently disabled/re-enabled, because keys may change. Verify
both zones become Active after the registrar publishes their DS records.

## Owner: account and email decisions

- Cloudflare and Vercel account 2FA: follow the
  [account 2FA checklist](account-2fa-checklist.md); this page does not record
  their state.
- `barrels.gd` receives mail through Cloudflare Email Routing (MX
  `route1/2/3.mx.cloudflare.net`, checked in public DNS on 11 Dec 2026); the
  unfinished Microsoft 365 verification TXT remains. The mail decision and its
  records are in [domain security](domain-security.md#6-email-for-barrelsgd).
  Existing Resend/SES sending records were preserved.
- `barrels.gd` DMARC is monitoring-only; `eugine.me` has no DMARC record. Inventory
  legitimate senders and establish reporting before adopting an enforcement policy.
- Review the Vercel Hobby plan against intended company/client use; no plan or
  billing changes were made.
- The interactive Cloudflare CLI OAuth grant is broad. Revoke it when maintenance
  is complete, or use a narrowly scoped token for recurring DNS automation.

## Deployment work still needed

- The Barrels homepage, Elections and Babydoll moved to Cloudflare Pages on 15 and 16 November 2026 (see the [Vercel exit plan](vercel-exit-plan.md)); the old Vercel projects no longer serve them.
- Configure Elections-specific Sentry credentials as described in the
  [deployment guide](../web/elections-deployment.md). No credentials were copied
  between applications or environments.
- Review existing personal-site and NISA preview environment scopes against
  intended backend/email services before separating credentials.
- Current availability is not recorded here: use the health table in
  [infrastructure](../infrastructure.md#health-checks), the
  [live contract checks](live-contract-checks.md) and the
  [integration readiness](integration-readiness.md) check for provider inputs.

## Rollback context

Previous Cloudflare settings were SSL `full`, minimum TLS `1.0`, and Always Use
HTTPS `off`. Removed NS records all had Auto TTL and the apex name `barrels.gd`.
The personal-site redirect previously returned 307. DNSSEC must not be disabled
after DS publication without coordinating removal of the registrar DS record.

References: [Cloudflare DNSSEC](https://developers.cloudflare.com/dns/dnssec/),
[Full (strict)](https://developers.cloudflare.com/ssl/origin-configuration/ssl-modes/full-strict/),
[DNS-only behavior](https://developers.cloudflare.com/dns/proxy-status/).
