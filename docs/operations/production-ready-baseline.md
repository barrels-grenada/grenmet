# Production-ready baseline

Not to be confused with [production-baseline.md](production-baseline.md) (database baseline).

**Status:** Active reference  
**Owner:** Barrels Grenada engineering  
**Last updated:** 2026-12-15  

Scores every Horizon 1 and maintain app against the 12-point production-ready checklist of Sprint 2 (#2872). Re-score by editing the table and the date; #2872 is the closed Sprint 2 record of the baseline. The gaps that remain are tracked in their own issues (#2348 CSP enforcement, #2910 per-app briefs, signers, pilots and access review, #2912 content refresh); the sprint tracking issue in [scrum](../scrum.md) holds the current goal.

Key: **Y** pass, **N** missing, **P** partial, **-** does not apply. Cells marked `*` changed between the 7 Dec and 14 Dec scores.

## The checklist

1. A named owner, a one-page brief and a client sign-off person.
2. A component on status.barrels.gd fed by a real readiness check.
3. Errors reach Sentry and someone is alerted.
4. Apps holding data: a backup and a restore tested this month.
5. End-to-end tests on the top 3 journeys, run against staging.
6. No placeholder or "coming soon" in the navigation.
7. Security headers and CSP enforced; Barrels ID sign-in with permissions checked on every action; access reviewed.
8. Phone width, slow connection, and offline where staff need it.
9. Basic accessibility: contrast, keyboard use, labelled controls.
10. The client can export its own data; every change is in the audit trail.
11. A runbook and an up-to-date `AGENTS.md`.
12. A named pilot group used it for a week and the client owner signed it off.

## Score (dev 8417b7179, production API release 38b223cc3)

| App | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| weather | N | P* | Y | - | Y | Y* | N | P | Y | - | Y | N |
| GMS portal | N | N | Y | Y | Y* | Y | N | P | Y* | Y* | P | N |
| cap | N | P* | Y | Y | Y* | Y | N | P | Y* | P | Y | N |
| gmsdash | N | N | Y | - | Y* | Y | N | P | Y* | - | Y* | N |
| auth | N | Y* | Y | Y | Y* | Y | P | P | Y | P | Y* | N |
| account | N | Y* | Y | Y | Y* | Y | P | P | P | P | Y* | N |
| admin | N | N | Y | Y | Y* | Y | P | P | Y* | P | Y* | N |
| API | N | Y* | Y | Y | P | - | P | - | - | P | Y | N |
| status page | - | Y* | - | - | N | - | - | - | - | - | Y* | - |
| barrels.gd | N | N | P* | - | P* | P | Y | Y | Y | - | P | N |
| Commit | N | N | P* | - | P* | Y | N | Y | Y* | - | P | N |
| Babydoll | N | N | P* | - | P* | P | N | Y | Y | - | Y | N |
| docs | N | N | Y | - | P* | Y | N | P | Y | - | P | N |
| CMS | N | N | Y | Y | P* | Y | N | P | Y* | P | P | N |
| Elections | N | N | Y | - | P* | Y | N | P | Y* | - | Y* | N |
| MBIA | N | N | Y | - | P* | P | N | P | Y* | - | Y* | N |
| Signal | N | N | Y | - | P* | P | N | P | Y* | - | P | N |

Row sources: the 7 and 14 Dec scoring comments on #2872 (code read from `origin/dev`; one GET per host; no sign-in, no writes).

## Live evidence, 15 Dec 2026

One GET per URL, no sign-in, no writes. The health URLs are those in [infrastructure](../infrastructure.md) health table.

| Check | Result |
|---|---|
| Production API `/api/v1/utils/ready/` | 200 `{"status":"ready"}`, release `38b223cc3` |
| Staging API `/api/v1/utils/ready/` | 200 `{"status":"ready"}`, release `38611b252` |
| `/api/health` on weather, gms, cap, gmsdash, auth, account, docs, cms, mbia, signal | 200 on all ten |
| `/api/health` on admin | 302 (Cloudflare Access gate, expected) |
| Roots of barrels.gd, commit, elections, status | 200 (static sites have no health route) |
| `Strict-Transport-Security` | `max-age=31536000` on weather and barrels.gd (item 7 HSTS part) |
| barrels.gd `Content-Security-Policy` | Enforced; no report address until our own intake exists, #2348 (items 3 and 7) |

Repository evidence on dev (test files under each app directory; a count is a map, not a measure): gms 136, cap 87, auth 82, account 102, admin 87, cms 48, elections 50, signal 22, mbia 21, gmsdash 14, commit 14, babydoll 13, docs 12, barrels 0. Runbooks in `docs/operations/`: account, admin, auth, elections, gmsdash, mbia, signal; none yet for gms, cap, cms, docs, barrels.gd, Commit or Babydoll (the CMS has an [editor guide](cms-editor-guide.md)).

## Gaps by app

- **Every app:** item 1 brief and signer, item 12 pilot week and sign-off, item 7 access review (#2910). CSP enforcement everywhere except barrels.gd (#2348).
- **weather, cap:** status component needs GMS agreement (2); cap audit and export (10); slow-network paint (8).
- **GMS portal:** status component (2); runbook (11); offline where staff need it (8).
- **gmsdash:** status component (2); enforced CSP (7); slow-network paint (8).
- **auth, account:** drop the report-only duplicate policy and fully enforce CSP (7); audit and export completeness (10); account axe still partial (9).
- **admin:** status component (2); roles, audit log and step-up MFA (#1655) for items 7 and 10.
- **API:** Tier 1 contract journeys partial (5); export across domains (10).
- **status page:** no smoke check of its own (5).
- **barrels.gd, Commit, Babydoll:** script-error reporting beyond CSP reports (3); journeys beyond a smoke check (5); runbooks for barrels.gd and Commit; CSP enforcement for Commit and Babydoll (7).
- **docs:** one host not yet chosen (#2908); runbook (11).
- **CMS, Signal:** runbooks (11); CMS export completeness (10); Signal and MBIA navigation still show sample or preview content, and the MBIA flight board is sample data (#2912).

## Open questions for the owner

These need an owner judgement and are not scored by engineering.

1. Item 1 and 12: who signs each app off for the client, and which pilot group runs each week (#2910).
2. Item 2: whether weather, cap and gmsdash get status components, which needs GMS agreement.
3. Item 4: which apps count as "holding data" for the monthly restore test (static sites are scored `-`).
4. Item 8: whether the 3-second slow-3G paint target applies to staff portals or only public sites.
5. Item 3: whether script-error reporting for static sites (beyond CSP reports) is required for `Y`.
6. Docs: which host to keep (#2908).

## Safety steps from the issue

Not scored here: token renewal (#2397, deadline 22 Dec) and server hardening (#2650) are owner tasks. Backup encryption (#2356) and production maintenance with a restore check (#1582) are closed; `docs/operations/restore-drill.md` is the procedure.
