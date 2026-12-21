# Sprint 4 warning desk: gap analysis

**Status:** Working plan (planning only; no code changed)  
**Owner:** Barrels Grenada engineering  
**Last updated:** 2026-12-21 (checked against `origin/dev` at `3b45ce919`)  
**Tracking issue:** #4566 (Sprint 4 goal)

**Sprint 4 goal (owner confirmed 21 Dec):** on staging, a GMS forecaster runs a
whole warning cycle on the warning desk: draft, approve, publish, cancel.

## Task contract

| Part | Content |
| --- | --- |
| Deliverable | This page: for each goal step, the code, API endpoints, permission keys and tests that exist on `dev`, what is missing, and which open issue or pull request covers it; then an ordered list of the remaining work. |
| Constraints | Docs only. Read from `origin/dev` at `3b45ce919` and from GitHub issues and pull requests on 21 Dec 2026. Staging itself, its secrets, its database and the owner's accounts were not reachable from where this was written, so every staging fact below is marked unverified. |
| Non-goals | Fixing any gap; changing the acceptance sheet (`docs/operations/cap-desk-acceptance.md`); emergency publish, Issue update, import, escalation and the other "Later" rows of that sheet; #1308 event-term icons. |
| Acceptance check | A pull request into `dev` that changes only this file, with the gap table and the ordered work list. |

## Summary

The goal needs no new feature code. Every step of the cycle is built,
permission-gated and tested on `dev`. What stands between `dev` and the goal is:

1. **The last two desk fixes are not on staging yet.** #4531 (desk XML for every
   status, cancel link) and #4536 (Exercise default on staging, self-approval with
   a follow-up review, migration `2027-01-09_cap_self_approval_review`) are in the
   open promotion PR #4568, not on `staging`.
2. **Owner steps that code cannot do:** staging accounts with the right console
   roles, and running the acceptance sheet.
3. **Verification gaps:** the full cycle journey in CI runs as a superuser, and not
   on pull requests; nothing signed-in checks the desk on staging.
4. **A stale doc:** the acceptance sheet's "Known gaps" still lists items that #4531
   fixed.

Correction to the sprint brief: **#4558 is not warning-desk work.** It is the API
test isolation guard for #2602 (fail a test that runs app SQL without `db_async`),
merged into `dev` on 21 Dec. It reaches staging in #4568 with everything else but
does not affect the desk.

## Gap table

Paths are relative to the repository root. API routes are under `/api/v1`;
the desk calls them through `apps/web/cap/src/app/desk/api/[...path]/route.ts`,
whose allow-list (`apps/web/cap/src/lib/desk/proxy-rules.ts`) already includes
`validate`, `submit`, `reviews`, `approve`, `publish`, `cancel` and `expire`.

| Step | Code (API / desk) | Endpoint | Permission key and default roles | Tests that exist | Missing or unverified | Covered by |
| --- | --- | --- | --- | --- | --- | --- |
| 0. Open the desk on staging | `apps/web/cap/src/lib/desk/gate.ts`, `src/proxy.ts`, `/auth/start` and `/auth/callback` | single sign-on via auth.barrels.gd, registry key `cap` | `cap.alert.read` (every CAP role) | `tests/staging/cap-desk-signed-out.spec.ts`, `apps/web/cap/e2e/desk-cache.spec.ts`, `src/app/desk/layout.test.tsx` | Unverified: `CAP_SSO_CLIENT_SECRET` set in the staging GitHub environment (unset, sign-in says it is off). No signed-in staging check. | Acceptance sheet P1 and P2 (owner) |
| 1. Draft | `service.create_alert`, `service.update_alert`, `service.validate_alert`; desk `/desk/new`, `components/desk/alert-editor.tsx`, `lib/desk/alert-form.ts` (Exercise default on staging, #4536) | `POST /cap/alerts`, `PATCH /cap/alerts/{id}`, `POST /cap/alerts/{id}/validate` | `cap.alert.create`, `cap.alert.edit` (`cap-author`, `cap-duty-supervisor`, `cap-admin`) | `tests/cap/test_cap_state_machine.py`, `test_cap_api.py`, `test_cap_schema.py`, `test_prepublish_checks.py`; `alert-editor.test.tsx`, `alert-form.test.ts`; e2e `cap-desk-new-warning.signed-in.spec.ts` (`@smoke`) | Exercise default not on staging until #4568 lands. | #4536 (merged), #4568 |
| 2. Request review | `service.submit_alert` (needs the `cap` approval policy row) | `POST /cap/alerts/{id}/submit` | `cap.alert.submit` (`cap-author`, `cap-duty-supervisor`, `cap-admin`) | `test_cap_state_machine.py::test_submit_from_draft_succeeds`, `::test_submit_without_policy_preserves_draft`; `alert-actions.test.tsx` | Unverified: the `cap` approval policy exists on staging (`src/baseline/catalogue.py` seeds it with `allow_self_approval` on). | Acceptance sheet P4 (owner) |
| 3. Approve | `service.approve_alert` reads `ApprovalPolicy.allow_self_approval`; self-approved warnings stay `review_pending` until `POST .../reviews` by someone else | `POST /cap/alerts/{id}/approve`, `POST /cap/alerts/{id}/reviews` | `cap.alert.approve` (`cap-approver`, `cap-admin`, `gms-lead`); `cap.alert.review` (same) | `tests/cap/test_cap_self_approval.py` (14 tests), `test_cap_state_machine.py::test_author_may_approve_and_publish_their_own_alert`; `alert-actions.test.tsx`, `app/desk/page.test.tsx` | Self-approval and review-pending UI not on staging until #4568 lands. Owner needs a second staging account with `cap-approver` only for sheet steps 7a and 7b. | #4536 (merged), #4568; owner step in #4566 |
| 4. Publish | `service.publish_alert` (needs `APPROVED` plus an `approve` audit event; CAP 1.2 schema; `expires` and area on Actual; signature when on); side effects as worker jobs in `src/cap/publish/`; `dispatch.py` sends nothing for non-Actual or non-Public | `POST /cap/alerts/{id}/publish`; staff XML `GET /cap/alerts/{id}/xml`; public `/api/cap/latest-active`, `/rss.xml`, `/{identifier}.xml` | `cap.alert.publish` (`cap-publisher`, `cap-duty-supervisor`, `cap-admin`) | `test_cap_state_machine.py::test_publish_from_approved_succeeds` and refusals, `test_cap_public_scope.py`, `test_cap_xsd_corpus.py`, `test_cap_xsd_refusal.py`, `test_cap_signed_publish.py`, `test_dispatch.py`; `app/desk/alerts/[id]/xml/route.test.ts`, `alert-delivery.test.tsx` | Desk XML for Exercise alerts (#4531) not on staging until #4568 lands. Run 2 (Actual) sends to every channel on for staging: owner must agree after reading the channel chips. Unverified: whether staging public feed URLs sit behind Cloudflare Access for anonymous readers (sheet gap 7). | #4531 (merged), #4568; owner decision at sheet step 2 |
| 5. Cancel | `service.cancel_alert` issues a public CAP Cancel message referencing the original; never blocked by schema or signing failure | `POST /cap/alerts/{id}/cancel` (reason required) | `cap.alert.cancel` (`cap-publisher`, `cap-duty-supervisor`, `cap-admin`); every default publish holder also holds cancel and expire | `test_cap_state_machine.py::test_cancel_from_published_succeeds`, `::test_cancel_requires_reason`, `::test_cancel_from_draft_raises`; `test_cap_cancel_expire_keys.py`; `desk-panels.test.tsx` ("Cancelled by" link) | "Cancelled by" link on the original (#4531) not on staging until #4568 lands. | #4531 (merged), #4568 |
| Whole cycle, automated | `apps/web/cap/e2e/cap-publish.signed-in.spec.ts` (draft, validate, request review, approve, publish, public feed, Issue update, cancel) | via the desk proxy | Runs as the seeded **superuser** (`e2e/desk-session.ts`) | Browser journeys workflow (`.github/workflows/e2e.yml`) | (a) Tagged `@journey-cap-publish`, not `@smoke`, so pull requests that touch the desk do not run it; only full runs do. (b) A superuser holds every key, so the journey cannot catch a role-split regression (author + approver + publisher, no superuser). (c) No signed-in CAP check in `tests/staging/`. | Not covered by any open issue |
| Sign-off | `docs/operations/cap-desk-acceptance.md` | — | — | — | Sheet status "Not yet run". Its "Known gaps" 1 (Exercise XML) and 5 (no link to the Cancel message) were fixed by #4531 but are still listed; gap 6 (stale "GMS Admin" text) is gone from user-facing desk text (one code comment remains in `app/desk/matrix/page.tsx`). | #918 (closes on owner sign-off), #4566 |

Roles are defined in `apps/api/fastapi/src/auth/permissions.py` (`DEFAULT_ROLES`,
`cap-author` to `gms-lead`). One account holding `cap-author`, `cap-approver` and
`cap-publisher` (or `cap-admin`) runs the whole cycle while self-approval is on.
`cap-duty-supervisor` cannot approve; `cap-admin` cannot emergency publish
(neither matters for the goal).

## Related open work and what it means for the goal

| Item | State on 21 Dec | Needed for the goal? |
| --- | --- | --- |
| #4568 promote `dev` to `staging` | Open; carries #4531, #4536, two CAP migrations | **Yes.** Blocking. |
| #918 warning desk in `apps/web/cap` | Open, `ready-for-human`; built, waits on the owner's sign-off | Yes; closes with the sign-off. |
| #4566 owner step: second staging account | Open checkbox | Yes for sheet steps 7a and 7b; the cycle itself runs on one account. |
| #1308 OASIS event-term icons | Flag off; waits on GMS approving the mapping | No. Listed under goal work in #4566, but no step of the cycle depends on it. Suggest moving it out of the goal list. |
| #4104 dissemination log and post-event review | Sprint 5 | No. |
| #3424 permission key splits | CAP slices done (`cap.alert.cancel`, `cap.alert.expire`, review, import, escalate); rest slipped to R2 | No. |
| #4459, #4444 shared admin shell gaps | Desk already on `AdminShell` (#4447 closed) | No, unless a gap blocks a desk button. |
| #4558 | Merged API test isolation guard | No (see Summary). |

## Ordered remaining work

1. **Land #4568 on staging** (automatic promotion; owner or release flow). Then
   confirm staging runs `3b45ce919` or later and both CAP migrations applied.
   Everything after depends on this.
2. **Refresh the acceptance sheet's "Known gaps"** (docs only, small): mark 1 and
   5 fixed by #4531 and 6 resolved, so the owner does not hunt for problems that
   are gone. Step 9 stays as written (public feeds are Actual only by contract),
   but can point to the desk's **CAP XML for this alert** link for Run 1.
3. **Owner: staging accounts.** Grant the tester's account `cap-author`,
   `cap-approver`, `cap-publisher` in the admin console; create the second account
   with `cap-approver` only (#4566 checkbox). Confirm sheet P1 to P4, including
   `CAP_SSO_CLIENT_SECRET` and the `cap` approval policy.
4. **Owner: run the acceptance sheet, Run 1 (Exercise).** This alone meets the
   goal's draft, approve, publish, cancel on staging. File each Fail as an issue.
5. **Owner decision, then Run 2 (Actual).** Only after reading the channel chips
   on the board; it sends to real staging channels. Needed to see the alert on
   the public feed and XML.
6. **Record the sign-off** in the sheet's results table and close #918 (unblocks
   #2277 follow-ups).
7. **Strengthen the automated check** (new story, after the goal, `points:3`
   suggested): run the cap publish journey as a non-superuser account holding
   only `cap-author`, `cap-approver` and `cap-publisher`, and tag a shortened
   draft, approve, publish, cancel path `@smoke` so desk pull requests run it.
   Touches `apps/web/cap/e2e/` and the journey seed (`apps/api/fastapi/scripts/seed_e2e_cap.py`).
8. **Optional, needs the owner:** a signed-in Exercise cycle in `tests/staging/`
   on the pattern of `gms-forecasts-desk.signed-in.spec.ts`, using a dedicated
   staging account whose credentials the owner adds as secrets (#4537 made such
   specs skip with a reason until then). Exercise only, cancelled at the end, so
   nothing reaches a channel.

Items 1 to 6 are the goal. Items 7 and 8 keep it from regressing and can follow
in Sprint 4 if capacity allows, or Sprint 5.

## What this page did not verify

- Anything on staging itself: deployed commit, secrets, seeded roles and policy,
  Cloudflare Access behaviour for `/feeds/*`.
- Whether #4568 merges automatically on green CI or waits for a person.
- Test pass status: no tests were run for this page; test names are taken from
  the files on `dev`.
