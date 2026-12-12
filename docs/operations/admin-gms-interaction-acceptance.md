# GAA admin and GMS interaction acceptance

**Status:** Active reference  
**Owner:** GMS (operational content); maintained by Barrels Grenada  
**Last updated:** 2026-12-11

This inventory covers every current page route and the distinct interaction
families below. Route discovery is not browser verification. An exhaustive proof
of every input combination is impossible; acceptance covers permissions, state
transitions, boundaries, failures and responsive presentation for each family.

## Environments and evidence

- Local: use isolated test databases for mutations and failures.
- Staging: start with read-only browsing. Use labelled records and sandbox
  providers for later mutation acceptance; never transmit real CAP alerts or
  perform live payments as a navigation test.
- Production: no mutation or deployment acceptance in this change.
- Unit tests and the Playwright journeys in CI (`e2e.yml`) do not replace this
  browser acceptance. Run the checklist on the host or a provisioned browser runner.

## Current implementation follow-ups

- New submissions through `start_workflow_for_entity` now reject missing active
  templates. Drafts may be saved before template setup; existing pre-workflow
  requests remain readable and actionable. Verify this distinction in staging.
- Partial account-creation failure recovery and incomplete staff saves now have
  UI regressions. Verify the full admin browser flow, including reload and retries.
- Backend verification used a broad HR/CAP/auth/onboarding run followed by
  targeted reruns. The final selection had 183 passes; its one legacy-fixture
  failure passed after correction. The admin suite passed 267 tests in 48 files.
  These automated checks do not replace staging browser acceptance.
- Browser, PDF, staging identity and external-provider acceptance remain pending.

## Required interaction families

| Area | Actions and states to exercise | Evidence required |
| --- | --- | --- |
| Shared shell | Sidebar, nested menus, command search, breadcrumbs, keyboard focus, Escape, mobile drawer, direct URLs and browser back | Browser at 375, 390, 768, 1024 and 1440 pixels |
| Identity | Sign in, invalid credentials, verification required, pending approval, session expiry, logout, logout-all, public proxy origin | Auth/API regressions plus signed-in browser |
| Staff | Existing account search, account creation, partial failure recovery, role assignment, personal/contact/address edits | User tests plus browser and saved record reload |
| HR Setup | Missing/disabled grades, preview/import, conflicts, repeat import, partial staff details, account disabling, supervisor validation, grade/policy edits | Catalogue/API and UI tests plus browser |
| Permissions | Superuser, active allowed grade, denied grade, other department, inactive account/grade, revoked credential, pending approval | API tests and separate browser identities |
| Dashboard/calendar | Loading, unavailable data, empty lists, filters, refresh interval, event creation/edit/cancel, date navigation, roster and holiday sources | Dashboard/calendar tests and browser |
| Rosters | Shift setup, date boundaries, draft edits/discard/save, import validation/errors, publication, closure, revisions | API and roster UI tests plus browser |
| HR requests | Every form: incomplete draft, reload, edit/delete, submit, approver inbox, approve/reject, status/ledger refresh, printing | HR/API/UI tests plus multi-account browser |
| Approval safety | Missing policy, self-approval denial, distinct approvers, unavailable approver, duplicate action, policy changes preserve active requests | API regressions and staged acceptance |
| Authored products | All 13 forms: draft, validation, preview confirmation, publish, concurrent edit, revise while snapshot stays public, expiry, withdrawal, attribution | Product/API tests plus editor-to-public browser |
| Public GMS products | Nine hazard destinations, forecast/outlook/marine feeds, empty versus unavailable state, current snapshots only, invalid kind | GMS/admin tests plus public browser |
| CAP | Compose, validate, submit, approve, publish/cancel/expire, duplicate/import, audit, public JSON/XML/RSS; missing policies | CAP tests; external dissemination requires sandbox configuration |
| WXWatch | Date controls, unavailable/empty slots, gallery image/lightbox, keyboard close, archive URLs | Gallery tests plus browser; collectors remain local |
| Aviation/wxRegister | Composer edits, local draft persistence, preview/print; distinguish prototypes from transmitted observations | Browser; do not claim automated transmission |
| Bus/janitorial/stores/services | Inspect each available action, persistence boundary, permissions, error state and navigation; identify mock or planned controls | Source review and browser; no false claim of live transactions |
| Public content | Images, dynamic slugs, missing pages, links, sharing/copy, archive/date navigation, subscription/contact forms where implemented | Content tests and browser; email requires sandbox |
| PDFs | All preview entry points, long documents, page breaks, fonts, clipping, response guidance, marine wording | Printed/exported artifact inspection |
| Integrations | API origins, CAP, storage, mail, Sentry, PostHog, Stripe: missing configuration, isolation, timeout and provider acceptance | Configuration tests plus environment-specific provider evidence |
| Database startup | Fresh schema, existing records, duplicate identity, missing catalogue, repeated repair, backup/restore and compatible-image rollback | Isolated DB tests and deployment logs; the monthly [restore drill](restore-drill.md) |

## Page route inventory

Each route still requires the applicable interaction-family checks above. Dynamic
segments need both valid and missing-record examples. A page that displays a
placeholder is not an implemented service.

The route list is the code, not this page: every `page.tsx` under
`apps/web/gaa-admin/src/app` and `apps/web/gms/src/app` is a route (folders in
parentheses are route groups and do not appear in the URL). List them with:

```bash
find apps/web/gaa-admin/src/app apps/web/gms/src/app -name page.tsx | sort
```

No route has recorded browser acceptance. Record the result per route in the
acceptance issue for the run, not here.
