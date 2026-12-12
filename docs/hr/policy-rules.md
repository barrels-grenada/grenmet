# GAA HR leave rules and accounting map

**Status:** Working evidence register for the GMS pilot, updated 2026-09-26. GMS is a department of GAA. This document records what the available sources say and what the current application does; it does not approve a policy or change an entitlement. HR must confirm coverage, amendments, current law, and operational interpretation before a rule becomes enforceable.  
**Owner:** GAA/GMS (policy); Barrels Grenada engineering (maintains this register)  
**Last updated:** 2026-12-11

**Scope:** The first official leave journey and the following leave-year allocation. Add rules for later HR work only when that work starts. Keep policy documents and employee balance files in their controlled locations; this register contains no personal data.

## Evidence and decision states

| State | Meaning |
| --- | --- |
| Source found | A local document says this; currency and applicability still need HR confirmation. |
| Agreement found | The union memorandum states a term; coverage and current applicability still need HR confirmation. |
| HR decision pending | A source exists, but implementation needs an operational interpretation or confirmation that it is in force. No row is in this state now; see Provisional. |
| Provisional | Best-effort default chosen on 2026-10-18 so the pilot can proceed. An HR administrator can edit it, it enforces nothing it cannot undo, and it still needs GAA HR confirmation. |
| Conflict | Sources or current records differ; no agent should choose a winner. |

Handbook and form references below are to local PDFs held privately by the owner; Agreement references are to the union memorandum, a controlled document kept privately by the owner (article and page references are in the private notes). Verify wording and numbers against the controlled original. The employee handbook has comments dated March 2004 in its footer; its effective version has not been verified. The GAA source register (kept privately by the owner) tracks provenance and conflicts.

The memorandum is a collective agreement between GAA and its staff union; its term, effective date and coverage are recorded in the private notes. It covers full-time bargaining-unit workers and excludes management. GMS roles appear in it, but this alone does not prove that every GMS employee is covered. HR must verify the signed copy, amendments, staff coverage, and policy hierarchy before applying any term.

## Rules needed for the first two stages

| Rule ID | Source and short reading | State | HR decision before enforcement |
| --- | --- | --- | --- |
| GAA-LV-SERVICE-01 | `employee_handbook.pdf`, p. 4: written employment terms identify commencement and whether prior employment counts as continuous service. | Provisional (2026-10-18): continuous service = recorded commencement date unless HR records an earlier recognised date; nothing is calculated from it. Editable at HR setup > Staff baseline (`/hr-setup`); confirm with GAA HR | Confirm each employee's continuous-service date and any recognised earlier service. |
| GAA-LV-PROBATION-01 | Handbook states a probation period with extension by mutual agreement. The union agreement also covers probation, extension and confirmation letters; details are kept privately. The extension language differs from the handbook. | Conflict | HR verifies each pilot employee's role, period, letters, extensions and applicable term; do not infer status from dates alone. |
| GAA-LV-VAC-ELIG-01 | Handbook and the union agreement (article details kept privately) state a continuous-service condition for annual vacation. | Agreement found | Confirm staff coverage, each continuous-service date and how service breaks are handled. |
| GAA-LV-VAC-AMOUNT-01 | Handbook points to the union agreement, which sets vacation entitlement by service band (rates per the agreement, private). | Agreement found | Confirm covered staff, service-band boundaries, how working days and calendar weeks reconcile for shifts, and any amendments. |
| GAA-LV-VAC-NOTICE-01 | `employee_handbook.pdf`, p. 12: vacation requests should reach the department manager at least one month before the proposed start. | Provisional (2026-10-18): the one-month notice is guidance only; a late request is not refused or warned and the approver decides. No code change, approver judgement; confirm with GAA HR | Decide whether late requests warn, require an exception, or are refused; record the authorised approver. |
| GAA-LV-VAC-CARRY-01 | Handbook p. 12 requires written carry-over approval. The union agreement permits limited deferral with minimum leave to be taken (terms kept privately). | Provisional (2026-10-18): no carry-over is added automatically; existing `LeaveCarryOver` rows stay visible as unverified, and HR may post any approved days as a balance adjustment. Editable at HR setup > Staff baseline (`/hr-setup`, balance dialog and import); confirm with GAA HR | Confirm approval authority, year boundary and counting units; find written evidence for existing `LeaveCarryOver` rows and flag missing evidence instead of deleting rows. |
| GAA-LV-VAC-EXIT-01 | `employee_handbook.pdf`, p. 12: accrued unused vacation is payable on exit after one year of service. | Source found | Confirm in-force wording; the HR portal records the balance statement and does not calculate pay. |
| GAA-LV-MED-ELIG-01 | Handbook and the union agreement (article details kept privately) tie sick leave to completed probation and set certified-day limits per the agreement (private). | Agreement found | Confirm covered staff, annual reset, how `SICK` maps to certified and uncertified categories, and interaction with current law. |
| GAA-LV-MED-CERT-01 | Handbook and the union agreement state different uncertified paid sick-leave limits by employee category and ask for a certificate after consecutive days (values per the agreement, private). | Provisional (2026-10-18): no category-based or certified/uncertified limit is encoded; every `SICK` request goes to manual approver review, nothing auto-approved or denied. Confirm with GAA HR and legal | HR and legal must verify current applicability and an appropriate implementation; do not encode a category-based rule from these documents alone. |
| GAA-LV-MAT-ELIG-01 | Handbook conflicts internally on service eligibility. The union agreement refers maternity leave to the Employment Act 1999 without stating a day count or service threshold. | Conflict | HR and legal resolve eligibility and duration against the law and governing documents before coding. |
| GAA-LV-OTHER-AMOUNT-01 | Handbook names paternity and bereavement. The union agreement sets paid special-leave limits and paternity conditions (values per the agreement, private). | Agreement found | Confirm category mapping, proof handling, covered staff and current-law effect; do not automatically convert paternity leave to vacation if proof is absent. |
| GAA-LV-JURY-01 | Handbook p. 16 requests a summons; the union agreement also covers jury duties. | Provisional (2026-10-18): `JURY_DUTY` leave type ("Jury Duty (provisional)" on the leave form). Submitting needs the summons reference in the reason; approver-reviewed. It posts to its own `JURY_DUTY` ledger row and never deducts the vacation balance; pay treatment is not decided or calculated. Confirm with GAA HR | Confirm how HR records it and its pay treatment, and whether it should keep its own balance row. |
| GAA-LV-HOLIDAY-01 | Handbook p. 8 recognises declared public holidays. The union agreement gives an extra day's leave when a public holiday occurs during vacation. | Provisional (2026-10-18): Grenada statutory holidays for 2026 and 2027 are loaded as provisional rows flagged to verify. The leave form shows "Policy (provisional): N public holiday(s) inside this vacation — HR may grant N extra day(s)" (`suggested_extra_days` on `/hr/leave/working-days`, annual vacation only, holidays on would-be working days) and never posts to a balance; HR grants any extra day by a balance adjustment. The timesheet prefill and editor mark rostered days that are public holidays (provisional ones flagged); no automatic pay rule. Editable at HR setup > Holidays (`/hr-setup`); confirm with GAA HR | Confirm holiday list, how the extra day counts for each shift pattern, and holiday pay treatment on timesheets. Reuse the existing `PublicHoliday` model. |
| GAA-LV-YEAR-01 | `employee_handbook.pdf`, p. 12: the vacation wording refers to a calendar year. | Provisional (2026-10-18): calendar year; no automatic January rollover or prorating, balances change only by HR-posted ledger entries. Editable by posting adjustments at HR setup > Staff baseline (`/hr-setup`); confirm with GAA HR | Confirm year boundary, prorating, allocations, and approved carry-over before automating January rollover. |
| GAA-LV-FORM-01 | `Application-For-Leave-of-Absence.pdf`, p. 1: the form captures leave type, balance before and after, requested dates, decision with possible changes, and expected return. | Provisional (2026-10-18): the app runs alongside paper; paper stays the record until HR signs the opening balances and sets a cutover date, recorded outside the app. Confirm with GAA HR | Confirm the current form and the exact app cutover date for this process. |
| GAA-LV-TYPES-01 | Leave form p. 1 offers vacation, maternity, professional appointment, bereavement, paternity, and other. The union agreement also lists sick, special, study, national service, jury duty, and compensatory training time. Current code (`LeaveType` in `hr/leave/models.py`) has `VACATION`, `SICK`, `CASUAL`, `MATERNITY`, `PATERNITY`, `STUDY`, `COMPASSIONATE`, `PROFESSIONAL_APPOINTMENT`, `BEREAVEMENT`, `WITHOUT_PAY`, `JURY_DUTY` and `OTHER`. | Conflict | Map agreement categories to form choices and existing codes with HR; retain historical codes until records are reconciled. |

The memorandum also describes certified illness during vacation as a reclassification that restores overlapping vacation days and requires mutual agreement to schedule the remaining leave. Training on a day off or during vacation can create compensatory time. These need distinct request and ledger treatment if HR includes them in the pilot; neither is an instruction to alter balances automatically.

`Study Leave Policy.pdf` is marked effective 1 June 2017; `training_policy.pdf` is marked “DRAFT PROPOSED” and differs on study benefits. Preserve the existing `STUDY` leave type, but decide application, bond, and benefit rules in the later study-leave stage. Do not adopt the draft as policy.

## Provisional assumptions (2026-10-18)

The owner decided to proceed on best assumptions and have HR correct them in the admin app afterwards (issue #379). Each default is conservative: it enforces nothing, auto-approves nothing and auto-denies nothing. Rows not listed here keep the state in the table above.

| Assumption | Value | Where HR edits it | Confidence |
| --- | --- | --- | --- |
| Public holidays 2026 and 2027 | 13 statutory days per year, source "provisional - verify with GAA HR"; Easter-based dates computed; Carnival Monday and Tuesday are the 2nd Monday and Tuesday of August; Emancipation Day 1 August; weekend and August dates flagged "Verify with HR"; no Sunday-to-Monday move assumed | HR setup > Holidays (`/hr-setup`): add, edit, delete, or load another year | Medium for Easter dates; low for Emancipation, Carnival and weekend observance |
| Opening balances | None invented; balances stay unset until HR supplies a signed export | HR setup > Staff baseline: balance dialog or CSV import (administrator) | n/a |
| Jury duty | `JURY_DUTY` leave type with the summons reference as the reason; no vacation deduction, no pay rule | Approver action; the type is code-defined | Medium |
| Public holiday in vacation or on a timesheet | Suggested extra day shown to the requester and HR, holiday marked on rostered timesheet days; nothing posted or paid automatically | HR setup > Holidays; balance adjustments in Staff baseline | Low to medium |
| Entitlements (vacation, sick, paternity and special leave per the agreement, private) | Not encoded; the memorandum figures guide HR when entering balances | Balances only, via the import or balance dialog | n/a |
| Continuous-service date | Commencement date unless HR records an earlier one | HR setup > Staff baseline | Medium |
| Vacation notice, carry-over, sick certification, leave year, form cutover | Not enforced; the approver decides (see the rows above) | Approver action; balance adjustments in Staff baseline | Medium |
| Approval policy | Existing defaults: no self-approval, distinct approvers | HR setup > Staff baseline, approval policies | High |
| Probation, maternity, leave-type mapping, agreement coverage | Unchanged: still Conflict or Agreement found | none | n/a |

Phase 0 checklist (issue #379), documentation view only: opening balances, an authenticated agreement reading and HR sign-off still need GAA HR. The holiday list and the former "HR decision pending" rows now hold provisional values. Built since (provisional): the `JURY_DUTY` leave type, the extra-day-for-holiday-in-vacation suggestion, and holiday marking on timesheets.

## Roster rules

The owner confirmed the roster terms on 2026-10-31 (issue #380). They are built as
editable data, all on by default; a break needs a supervisor's recorded reason. Values,
the engine's readings and the owner's decisions of 31 Oct 2026 are in
[roster rules](roster-rules.md). No minimum-rest rule applies. Overtime is counted in
hours by rate band only; pay treatment remains future payroll work.

## Inputs to request from GAA HR

1. HR authentication of the supplied 2024–28 memorandum, its amendments, covered staff groups, and which GMS staff are in the bargaining unit. Record the HR-approved interpretation where it and the handbook differ.
2. The opening balance export for each pilot employee and leave type, with its **as-of date**, units, year, any already-approved future leave deduction, and HR sign-off. Keep the source file as controlled evidence.
3. The currently approved handbook, leave form, holiday list, and any written carry-over approvals. HR should decide how to handle legacy rows without evidence.
4. A small set of real, anonymised examples: ordinary staff, shift staff, part-year service, overnight shift, public holiday, partial day, and approved leave crossing a year boundary. HR should state whether each uses calendar days, scheduled working days, or another count.
5. The current approval and temporary cover practice, including who can appoint a stand-in, when pending work moves, and who can cancel approved leave.

The register can be reviewed immediately; missing inputs block only the rules that depend on them. A source moves to “approved for enforcement” only when HR records the version, effective date, interpretation, and approver.

## Current leave balance and request map

**Updated 2026-09-25 (Stage 3.1a, ledger core).** Every ledger read and write now goes through [`hr/leave/ledger.py`](../../apps/api/fastapi/src/hr/leave/ledger.py). [`LeaveBalanceEvent`](../../apps/api/fastapi/src/hr/leave/models.py) stores a delta, the resulting balance, an `entry_kind` (`OPENING`, `ADJUSTMENT`, `APPROVAL_DEBIT`, `CANCELLATION_REVERSAL`) and a per-employee, per-leave-type `sequence`. The database enforces one sequence per (user, leave type) and one approval debit per leave request. Migration `c9d0e1f2a3b4` backfilled existing rows in `created_at, id` order and stops, listing the request IDs, if any request already has more than one debit. The ledger still has no leave-year, effective-date or import-provenance field. Organisation ownership still follows the employee through `user_id`.

### Writers and readers

| Path | Effect through the ledger |
| --- | --- |
| [`hr/leave/opening_balances.py::set_balance`](../../apps/api/fastapi/src/hr/leave/opening_balances.py) and [staff setup UI](../../apps/web/gaa-admin/src/components/hr/setup/staff-setup.tsx) | `ledger.set_to`: the first entry is `OPENING`, later ones `ADJUSTMENT`. Still no as-of date or import identifier column (Stage 3.1c). |
| [`hr/leave/opening_balances.py`](../../apps/api/fastapi/src/hr/leave/opening_balances.py) and [balance import panel](../../apps/web/gaa-admin/src/components/hr/setup/balance-import.tsx) | Bulk opening balances from a CSV of the official leave records, posted through `ledger.set_to`. The source and as-of date are kept in the entry reason and the baseline audit, not in a column. Leave types must be exact codes; no mapping from another system's names is assumed. |
| [`hr/leave/service.py::action_leave_request`](../../apps/api/fastapi/src/hr/leave/service.py) | Legacy approval re-reads the request under the employee lock and posts one `APPROVAL_DEBIT`; a concurrent second approval is refused. |
| [`hr/workflow/finalize.py::finalize_entity`](../../apps/api/fastapi/src/hr/workflow/finalize.py) | Final workflow approval posts one `APPROVAL_DEBIT`; a repeat returns the existing entry. |
| `hr/leave/readiness.py::require_leave_ready`, leave request creation | `ledger.has_entry` checks that an opening exists. |
| [`hr/dashboard/service.py`](../../apps/api/fastapi/src/hr/dashboard/service.py) and [dashboard UI](../../apps/web/gaa-admin/src/components/hr/dashboard/dashboard-data.ts) | `ledger.balance` for vacation. |
| [`hr/service.py::_build_profile_response`](../../apps/api/fastapi/src/hr/service.py) | `leave.balances` from `ledger.balances`, so it matches the dashboard. The old `LeaveCarryOver` figures appear only as `leave.unverified_carry_over`. The old `LeaveBalance` table is no longer read but is kept for the reconciliation report (Stage 3.1b). |

Still open: a policy for backdated corrections. Cancelling approved leave posts a `CANCELLATION_REVERSAL` that restores exactly the approval debit (`ledger.reverse_approval`).

### Reconciliation report (Stage 3.1b)

`python scripts/leave_reconciliation.py [--organisation gaa] [--require-reconciled]` (from `apps/api/fastapi`, after migration `c9d0e1f2a3b4`) prints one CSV row per active employee and leave type. It is read-only; logic is in [`hr/leave/reconciliation.py`](../../apps/api/fastapi/src/hr/leave/reconciliation.py). Findings:

| Finding | Meaning | HR action |
| --- | --- | --- |
| `NO_OPENING` | No ledger entry for this type. | Record the verified opening in staff setup. |
| `FIRST_ENTRY_NOT_OPENING`, `SEQUENCE_GAP`, `REPLAY_MISMATCH` | The ledger chain does not replay cleanly. | Escalate to Barrels; correct with a reviewed adjustment, never by editing rows. |
| `LEGACY_BALANCE_DIFFERS` | Old `LeaveBalance` disagrees with the ledger. | Confirm which figure is right; record it as a verified balance. |
| `UNVERIFIED_CARRY_OVER` | Old carry-over days exist (GAA-LV-VAC-CARRY-01). | Supply the written approval or decide the days lapse; the report never adds them to the balance. |

The output contains staff emails and employee numbers. Send it only to GAA HR and file it with the controlled balance evidence, not in the repository. A pilot employee is ready for the leave form cutover when every row for them has no findings and HR has signed the figures.

### Request state map and gaps to verify

The [leave router](../../apps/api/fastapi/src/hr/leave/router.py) exposes create, edit, delete, submit, action, and list endpoints. [Workflow service](../../apps/api/fastapi/src/hr/workflow/service.py) supports draft submission, return, resubmission, approval, rejection, and cancellation. Its leave finaliser runs on final approval or rejection; cancellation and return need explicit balance and entity-state checks. The current leave router has no dedicated approved-request amendment or reversal endpoint. [Signature capture](../../apps/api/fastapi/src/hr/signatures/service.py) stores a signed entity record, so return, revision, and resubmission need a signed-version test. These are implementation risks to test, not conclusions that every path is broken.

## First accounting change: implementation brief

**Goal:** Every pilot balance shown to staff and HR can be reproduced from one ordered event stream and reconciled to HR's signed opening figures at their as-of date. This brief was the first code change after the evidence stage and is implemented (`leave/ledger.py`, `leave/reconciliation.py`, `scripts/leave_reconciliation.py`; see above); the full leave journey and leave-year engine follow as separate reviewable work.

**Scope to inspect and change together:** the three production writers above; `LeaveBalanceEvent` and any required migration; old balance and carry-over readers in `hr/service.py`; dashboard reader; baseline import path; affected schemas, routes, generated client, and web consumers if the public contract changes. Reuse existing workflow and permission checks. Do not silently copy old integer balances over HR's signed source.

**Accounting invariants to design and test:**

1. One posting service owns opening, adjustment, approval debit, and reversal semantics. An approval has one stable source key and cannot post twice, including two concurrent clicks. Corrections append reversing or adjusting events; posted history remains intact.
2. Event ordering is deterministic. A replay yields the recorded balance after every event; backdated entries, partial days, negative balances, and year boundaries have explicit decisions. Store enough provenance to distinguish imported opening figures from later adjustments.
3. The HR import records source file identity, as-of date, unit, staff/type mapping, reviewer, and whether future leave was already deducted. Re-running the same import has no new financial effect; an amended file needs a reviewed correction.
4. Every read, count, export, write, and notification remains scoped to the authorised employee and organisation. Extend the existing synthetic second-organisation test coverage. Document the ownership path for any table without its own organisation key.
5. The old profile and dashboard agree for every pilot employee before the leave form cuts over. Unapproved carry-over remains visible as a discrepancy, with evidence requested rather than discarded.

**Acceptance evidence:** focused tests for duplicate and concurrent approval, repeat import, adjustment and reversal, fractional days, event ordering, second-organisation denial, and profile/dashboard agreement; a discrepancy report for all pilot employees; HR sign-off on every opening figure; a disposable-database migration rehearsal. The later complete journey must also exercise return/re-sign, approver cover, approved cancellation, notification failure, and roster effects before paper retirement.

**Approval boundary:** implementing this brief will touch SQLAlchemy schema, Alembic, and likely the public FastAPI contract. Follow the repository's schema and API change gates with exact files and migrations reviewed at that stage. This Stage 0 document changes no code, data, policy, or app behaviour.
