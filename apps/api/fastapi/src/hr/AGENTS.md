# hr domain — agent context

**Owner:** Barrels HR, a Barrels product (ADR-0079). GAA is its first customer and the acceptance authority for GAA use; GMS is the pilot department.

This file holds the rules in short form. How each part works (layout, mechanics, keys, tests) is in
[`docs/api/hr-reference.md`](../../../../../docs/api/hr-reference.md): read the section for the
area you change before editing it, and update it in the same PR.

## Layout
Sub-packages, each with its own `router.py`/`service.py`/`schemas.py`/`models.py`:
`absentee`, `attendance`, `calendar`, `dailystatus`, `dashboard`, `documents`, `exchange`, `leave`, `parking`, `payroll` (pay-input quantities for HrPlus; see Payroll below), `read_sign`, `roster`, `signatures`, `timesheet`, `training`, `workflow`. Profile/employment routes are in `routers/profile.py`; organisations in `organisations.py`.
All tables live in the `hr` schema of the main database (main Alembic history).

## Invariants
- **Approvals go through `workflow/`** (named approvers, ADR-0008). Do not add ad-hoc approval state to a form model. Each state machine (workflow, timesheet, attendance, roster period) has one declared `transitions.py` table, and every status write goes through its `move_*` function.
- **No safety data:** `hr` (and the `staff` directory) never imports `cases` or `incidents` (ICAO Annex 19, ADR-0079 decision 9); `NEVER_IMPORTS` in `src/module_layers.py`, enforced with no allowlist.
- **Organisation boundary:** records are scoped by organisation/department (`docs/hr/organisation-boundary.md`). Use `src.auth.policy.can_act_on_user…` for cross-user access; never trust a client-supplied user or department ID.
- **Change history:** models registered in `hr/audit.py` (`registry.track`) are audited on flush. Register new HR models that hold personal or approval data; mark sensitive fields.
- **Review keys (#3424, D5, #4329):** `timesheet.approve` approves on the timesheet route and on `apply_workflow_action`; rejecting or returning needs `timesheet.review.reject`/`.return` on top of `workflow.instance.action` (`TIMESHEET_ACTION_KEYS`); phone punches need `attendance.punches.approve` or `.reject`.
- **Terminal punches (ADR-0040):** store only the device user ID and punch time, never biometric data. Every write is made as the employee through `save_attendance`, only after the HR actor passes `timesheet.submit.proxy` and `can_act_on_user`; otherwise the punch is REFUSED and nothing is written.
- **Document files (#2922, ADR-0091):** new uploads are PDF or images only (`ALLOWED_CONTENT_TYPES`); `STORED_CONTENT_TYPES` also covers Office files filed earlier, for downloads. `documents/sniff.py` checks magic bytes and extension on upload. Download redirects to a presigned `attachment` URL and writes a `download` audit entry (ids only).
- **Self-read:** `GET /hr/me/employment` and `GET /hr/leave-requests/me` return only the caller's own data, take no user ID and have no superuser shortcut.
- **One phone number (#2732):** `user.contact_phone` is the only stored number Account and reminders use; other text stays in `user_profile.phone`, shown only while there is no account number.
- **Notifications** are declared in `hr/notifications.py` and sent through `notify` in the same transaction. Permission keys (`roster.*`, `timesheet.*`, `leave.*`, `calendar.*`, …) are declared in `src/hr/register.py`; default roles stay in `src/auth/permissions.py`.

## Ending employment
- **Action keys (#3424):** a transfer needs `hr.employment.transfer`; a status or end-date change needs `hr.employment.end`; both beside `hr.employment.manage`. Removing someone's profile photo needs `hr.profile_photo.remove` instead of `hr.employment.manage`. Roster publish and close need `roster.period.publish`/`.close`; a grade change needs `hr.employment.grade`; clock points and terminals need `attendance.sites.manage` and `attendance.terminals.manage`. The lists every organisation shares need `roster.shift_types.manage`, `roster.holidays.manage` or `roster.holidays.remove` instead of `roster.manage`, held without a scope (`roster/service.require_shared_catalogue`).
- **One status writer:** every change of `EmploymentRecord.status` goes through `baseline/employment_status.set_employment_status`; it ends the user's live assignments in that organisation (except SELF-scope `staff` and `account-member`, #2361), audited. INACTIVE is permanent for roles.
- **Console step-up (#3344, #3347, #3453):** a change that stops or restores a console role needs console step-up, asked of a superuser only. A department-scope HR admin gets 403 for any status change of someone who holds a live ALL-scope assignment (#3352). Plain global `user_role` links count as organisation-wide for this refusal when the change flips liveness (ACTIVE to not ACTIVE or back): they pause and come back without step-up, so a department admin gets 403 (#3627; any end-date edit is refused the same way).
- **End date** is the last day; roles end at midnight after it (Grenada time, never UTC). `end_due_employment_records` (04:10 UTC) terminates due records, each in its own savepoint. Reinstating with a past end date is 400.
- **Never delete an `EmploymentRecord`;** account deletion anonymises (ADR-0058). A person with an unended employment cannot delete their own account (403). A user cannot change their own employment status or last day. The deletion step (`hr/account_deletion.py`) also deletes the saved signature; signed documents are kept and verify on their own copy. A new notice that can name a person (one of its `variables`) goes into `NAME_THE_REQUESTER` or that step (`tests/notifications/test_named_people.py`). A new form starts with `grants.refuse_deleted_account`, then `lock_form`; never take an account lock after a row (`tests/hr/test_deletion_takes_turns.py`).
- **Personal details on deletion (ADR-0058 s7):** deletion clears `user_profile` emergency contact, phone, gender and nationality, always. Date of birth and `user_address` are kept for a person who has or had an employment record, for 6 years after employment ends (`FORMER_STAFF_PERSONAL_DETAILS_RETENTION_YEARS`, `hr/retention.py`; core statements, audited with ids only), and deleted for anyone with no employment record.

## Payroll (`payroll/`)
Owner: Barrels engineering for GAA; HrPlus stays the payroll of record. Pay items, rates and tax are organisation data in dated tables.
- **No NIS number or bank account is stored,** logged or exported; the bank column reads NOT STORED. Logs and Sentry hold IDs and counts only.
- **Only approved attendance counts;** lines change only while the period is OPEN (`pay_line_locked`); payslips are append-only (`payslip_append_only`) with an HMAC from `PAYSLIP_HMAC_KEYS` (no key: issue is refused).
- **Two people:** submit starts a `PAYROLL_RUN` workflow; the generic workflow endpoints refuse `pay_period`; approve and return need `hr.payroll.approve` (organisation-wide) and, for approve, an MFA session.
- **Keys:** `hr.payroll.read.department`, `.prepare`, `.approve`, `.export`, `.read.self` go to no default role; prepare, approve and export need ALL scope; export needs MFA and writes `pay_period_export`. `hr.payroll.read.amounts` is the only way to see money, and every organisation-wide amount read also needs a fresh step-up (#3934, `access.require_step_up` after the permission check). `hr.payroll.rates.manage` writes need MFA; nobody sets their own basic pay.
- **HARD RULE:** `issue-approval` refuses while any tax or social-insurance table used is PROVISIONAL or any line is unpriced. Money is integer minor units (XCD cents), half-up per line.
- Further payroll rules, the `payroll/service.py` split, roster rules and leave rules are in the reference.

## Read before you change

| Area | Reference section |
| --- | --- |
| Workflow, state machines, review keys, punches, documents, notifications | Invariants in detail |
| Employment status, end date, transfer, deletion | Ending employment |
| `payroll/` rules, deductions, payslips | Payroll (`payroll/`) |
| `roster/` rules and overrides | Roster rules |
| Splitting `payroll/service.py` | Splitting `payroll/service.py` |
| Leave days and overlap | Leave rules |

## Adding a form module
Follow `docs/hr/adding-a-form-module.md`; map paper forms with `docs/hr/forms-inventory.md`.
For cross-form attendance, roster and PDF alignment, follow `docs/hr/end-to-end-alignment.md`; distinguish scheduled work, actual attendance and approved absence.

## Tests
`tests/hr/` — service tests per sub-domain, `test_authz.py`, `test_organisation_boundary.py`, workflow tests. Use real JWT fixtures and `db_async`.

## Related
ADR-0008, ADR-0009, `docs/web/gaa-admin-reference.md` (`/hr`), `docs/hr/`.
