# Sprint 4 warning desk: gap analysis

**Status:** Working plan (planning only; no code changed)  
**Owner:** Barrels Grenada engineering  
**Last updated:** 2026-12-21 (updated against `origin/dev` at `85a657c2c` and `origin/staging` at `8a71de593`)  
**Tracking issue:** #4566 (Sprint 4 goal)

**Sprint 4 goal (owner confirmed 21 Dec):** on staging, a GMS forecaster runs a
whole warning cycle on the warning desk: draft, approve, publish, cancel.

## Task contract

| Part | Content |
| --- | --- |
| Deliverable | This page: for each goal step, the code, API endpoints, permission keys and tests that exist on `dev`, what is missing, and which open issue or pull request covers it; then an ordered list of the remaining work. |
| Constraints | Docs only. Read from `origin/dev` and `origin/staging`, and from GitHub issues, pull requests and workflow runs, on 21 Dec 2026. Staging's secrets, database and people's accounts were not read; a staging fact below comes from the `staging` branch or from a named CI run. |
| Non-goals | Fixing any gap; changing the acceptance sheet (`docs/operations/cap-desk-acceptance.md`); emergency publish, Issue update, import, escalation and the other "Later" rows of that sheet; #1308 event-term icons. |
| Acceptance check | A pull request into `dev` that changes only this file, with the gap table and the ordered work list. |

## Summary

The goal needs no new feature code. The code is on `staging`, and the automated
Exercise cycle (draft, approve, publish, cancel) has passed there once. What
remains is the run by a person.

1. **On staging:** #4531 and #4536 (via #4568), and since then the desk's "Who
   was told" log (#4593) and review notes (#4594). `staging` at `8a71de593`
   (#4601) carries `dev` up to `85a657c2c`.
2. **Automated on staging:** the Staging journeys job of Staging Smoke run
   50912339568, on staging commit `989c9ed08`, passed
   `tests/staging/cap-warning-cycle.signed-in.spec.ts` (#4572, #4574). It signs in
   as the staging test account, drafts an Exercise, approves it itself, publishes,
   checks that the public hub does not show it, and cancels. No Staging Smoke run
   on `8a71de593` had appeared when this was written.
3. **Owner steps that code cannot do:** accounts with the right console roles for
   the person testing, a second approver account, and running the acceptance
   sheet, which still says "Not yet run".
4. **Closed since the first version of this page:** the sheet's "Known gaps"
   (#4575, #4585), a non-superuser cycle journey in CI (#4576) and a signed-in
   desk check on staging (#4572).

Correction to the sprint brief: **#4558 is not warning-desk work.** It is the API
test isolation guard for #2602 (fail a test that runs app SQL without `db_async`).

## Gap table

Paths are relative to the repository root. API routes are under `/api/v1`;
the desk calls them through `apps/web/cap/src/app/desk/api/[...path]/route.ts`,
whose allow-list (`apps/web/cap/src/lib/desk/proxy-rules.ts`) already includes
`validate`, `submit`, `reviews`, `approve`, `publish`, `cancel` and `expire`.

| Step | Code (API / desk) | Endpoint | Permission key and default roles | Tests that exist | Missing or unverified | Covered by |
| --- | --- | --- | --- | --- | --- | --- |
| 0. Open the desk on staging | `apps/web/cap/src/lib/desk/gate.ts`, `src/proxy.ts`, `/auth/start` and `/auth/callback` | single sign-on via auth.barrels.gd, registry key `cap` | `cap.alert.read` (every CAP role) | `tests/staging/cap-desk-signed-out.spec.ts`, `tests/staging/cap-warning-cycle.signed-in.spec.ts`, `apps/web/cap/e2e/desk-cache.spec.ts`, `src/app/desk/layout.test.tsx` | Single sign-on to the desk worked for the staging test account (run 50912339568). | Acceptance sheet P1 and P2 (owner) |
| 1. Draft | `service.create_alert`, `service.update_alert`, `service.validate_alert`; desk `/desk/new`, `components/desk/alert-editor.tsx`, `lib/desk/alert-form.ts` (Exercise default on staging, #4536) | `POST /cap/alerts`, `PATCH /cap/alerts/{id}`, `POST /cap/alerts/{id}/validate` | `cap.alert.create`, `cap.alert.edit` (`cap-author`, `cap-duty-supervisor`, `cap-admin`) | `tests/cap/test_cap_state_machine.py`, `test_cap_api.py`, `test_cap_schema.py`, `test_prepublish_checks.py`; `alert-editor.test.tsx`, `alert-form.test.ts`; e2e `cap-desk-new-warning.signed-in.spec.ts` (full runs), `cap-desk-board.signed-in.spec.ts` (`@smoke`) | The staging journey saw the Exercise notice on a new warning and saved its draft through the desk proxy, so the editor's area pickers and **Save draft** are not exercised on staging. | #4536; sheet step 3 |
| 2. Request review | `service.submit_alert` (needs the `cap` approval policy row) | `POST /cap/alerts/{id}/submit` | `cap.alert.submit` (`cap-author`, `cap-duty-supervisor`, `cap-admin`) | `test_cap_state_machine.py::test_submit_from_draft_succeeds`, `::test_submit_without_policy_preserves_draft`; `alert-actions.test.tsx` | Request review worked on staging (run 50912339568). `src/baseline/catalogue.py` seeds the `cap` policy with `allow_self_approval` on. | Acceptance sheet P4 (owner) |
| 3. Approve | `service.approve_alert` reads `ApprovalPolicy.allow_self_approval`; self-approved warnings stay `review_pending` until `POST .../reviews` by someone else | `POST /cap/alerts/{id}/approve`, `POST /cap/alerts/{id}/reviews` | `cap.alert.approve` (`cap-approver`, `cap-admin`, `gms-lead`); `cap.alert.review` (same) | `tests/cap/test_cap_self_approval.py` (14 tests), `test_cap_state_machine.py::test_author_may_approve_and_publish_their_own_alert`; `alert-actions.test.tsx`, `app/desk/page.test.tsx` | Self-approval worked on staging (run 50912339568). The review by a second person has not been run there: it needs a second staging account with `cap-approver` only (sheet steps 7a and 7b). | #4536; owner step in #4566 |
| 4. Publish | `service.publish_alert` (needs `APPROVED` plus an `approve` audit event; CAP 1.2 schema; `expires` and area on Actual; signature when on); side effects as worker jobs in `src/cap/publish/`; `dispatch.py` sends nothing for non-Actual or non-Public | `POST /cap/alerts/{id}/publish`; staff XML `GET /cap/alerts/{id}/xml`; public `/api/cap/latest-active`, `/rss.xml`, `/{identifier}.xml` | `cap.alert.publish` (`cap-publisher`, `cap-duty-supervisor`, `cap-admin`) | `test_cap_state_machine.py::test_publish_from_approved_succeeds` and refusals, `test_cap_public_scope.py`, `test_cap_xsd_corpus.py`, `test_cap_xsd_refusal.py`, `test_cap_signed_publish.py`, `test_dispatch.py`; `app/desk/alerts/[id]/xml/route.test.ts`, `alert-delivery.test.tsx` | Desk XML for Exercise alerts (#4531) is on staging; the journey does not open it (sheet step 9). Run 2 (Actual) sends to every channel on for staging: owner must agree after reading the channel chips. Unverified: whether staging public feed URLs sit behind Cloudflare Access for anonymous readers (sheet gap 7). | #4531; owner decision at sheet step 2 |
| 5. Cancel | `service.cancel_alert` issues a public CAP Cancel message referencing the original; never blocked by schema or signing failure | `POST /cap/alerts/{id}/cancel` (reason required) | `cap.alert.cancel` (`cap-publisher`, `cap-duty-supervisor`, `cap-admin`); every default publish holder also holds cancel and expire | `test_cap_state_machine.py::test_cancel_from_published_succeeds`, `::test_cancel_requires_reason`, `::test_cancel_from_draft_raises`; `test_cap_cancel_expire_keys.py`; `desk-panels.test.tsx` ("Cancelled by" link) | Cancel worked on staging (run 50912339568). The journey does not check the "Cancelled by" link (#4531, sheet step 11). | #4531; sheet steps 10 and 11 |
| Whole cycle, automated | `apps/web/cap/e2e/cap-forecaster-cycle.signed-in.spec.ts` (local, `@smoke`, not a superuser, only `cap-author`, `cap-approver`, `cap-publisher`); `e2e/cap-publish.signed-in.spec.ts` (superuser, adds Issue update and the public feed); `tests/staging/cap-warning-cycle.signed-in.spec.ts` (staging, Exercise only) | via the desk proxy | See the files | Browser journeys (`.github/workflows/e2e.yml`); Staging journeys (`.github/workflows/staging-smoke.yml`) | (a) `cap-publish` is still not `@smoke`, so only full runs do the Issue update step. (b) The staging journey uses one account, so it never covers the second person's review. Which roles that account holds, and whether it is a superuser, was not checked. | #4572, #4574, #4576 |
| Sign-off | `docs/operations/cap-desk-acceptance.md` | — | — | — | Sheet status "Not yet run". Its "Known gaps" are up to date as of 21 Dec: 1, 5 and 6 fixed, 2, 3, 4 and 7 still true. | #918 (closes on owner sign-off), #4566 |
| After the cycle (not part of the goal) | "Who was told" log and review notes on the alert page | `GET` and `POST` on the dissemination log and review notes, `cap/router.py` | `cap.dissemination.record`, `cap.postevent.record` (`cap-publisher`, `cap-duty-supervisor`, `cap-admin`) | `tests/cap/test_cap_dissemination.py`; `dissemination-actions.test.ts`, `post-event-review-actions.test.ts` | Not checked on staging with a real account. #4593 and #4594 list what is left: the API returns only a user id for the author. | #4104, #4593, #4594 |

Roles are defined in `apps/api/fastapi/src/auth/permissions.py` (`DEFAULT_ROLES`,
`cap-author` to `gms-lead`). One account holding `cap-author`, `cap-approver` and
`cap-publisher` (or `cap-admin`) runs the whole cycle while self-approval is on.
`cap-duty-supervisor` cannot approve; `cap-admin` cannot emergency publish
(neither matters for the goal).

## Related open work and what it means for the goal

| Item | State on 21 Dec | Needed for the goal? |
| --- | --- | --- |
| #4568, #4595, #4601 promotions `dev` to `staging` | Merged | Done. |
| #918 warning desk in `apps/web/cap` | Open, `ready-for-human`; built, waits on the owner's sign-off | Yes; closes with the sign-off. |
| #4566 owner step: second staging account | Open checkbox | Yes for sheet steps 7a and 7b; the cycle itself runs on one account. |
| #1308 OASIS event-term icons | Open; flag off, waits on GMS approving the mapping | No. Listed under goal work in #4566, but no step of the cycle depends on it. Suggest moving it out of the goal list. |
| #4104 dissemination log and post-event review | Open; desk screens merged (#4593, #4594) and on staging | No. |
| #3424 permission key splits | Open; CAP slices done (`cap.alert.cancel`, `cap.alert.expire`, review, import, escalate) | No. |
| #4459, #4444 shared admin shell gaps | Open; desk already on `AdminShell` (#4447 closed) | No, unless a gap blocks a desk button. |

## Ordered remaining work

1. **Owner: staging accounts.** Grant the tester's account `cap-author`,
   `cap-approver`, `cap-publisher` in the admin console; create the second account
   with `cap-approver` only (#4566 checkbox). Confirm sheet P1 to P4.
2. **Owner: run the acceptance sheet, Run 1 (Exercise).** This alone meets the
   goal's draft, approve, publish, cancel on staging by a person. File each Fail
   as an issue.
3. **Owner decision, then Run 2 (Actual).** Only after reading the channel chips
   on the board; it sends to real staging channels. #4566 warns that an Actual,
   Public test alert on staging emails every confirmed subscriber, so check that
   list first. Run 2 is needed to see the alert on the public feed and XML.
4. **Record the sign-off** in the sheet's results table and close #918 (unblocks
   #2277 follow-ups).

The first version of this list also had: land #4568, refresh the sheet's known
gaps, run the CI cycle as a non-superuser and add a signed-in Exercise cycle on
staging. All four are done (#4568; #4575 and #4585; #4576; #4572 and #4574).

## What this page did not verify

- Staging itself was not opened. Staging facts come from the `staging` branch and
  from Staging Smoke run 50912339568 (commit `989c9ed08`).
- Whether the journeys pass on `8a71de593`.
- The staging test account's roles, and the roles of any person's account.
- Cloudflare Access behaviour for `/feeds/*`.
- No tests were run for this page; test names are taken from the files on `dev`.
