# HR reference

**Status:** Active reference  
**Owner:** Barrels HR (ADR-0079); GAA is its first customer  
**Last updated:** 2026-12-22

How the hr domain works, moved unchanged out of `apps/api/fastapi/src/hr/AGENTS.md` so
agents load it only when they work on that area. The AGENTS.md file keeps the rules in
short form and says which section to read. Paths without a folder are files in `apps/api/fastapi/src/hr/`; `tests/...` is under `apps/api/fastapi/`.
Keep this file current in the PR that changes the behaviour.

## Invariants in detail

### Approvals, boundary, state machines and change history

- **Approvals go through `workflow/`** (named approvers, ADR-0008). Do not add ad-hoc approval state to a form model.
- **Changing a form.** An edit, a send and a delete of a leave request, absentee report, daily status report, parking permit or shift exchange start with `dependencies.lock_form`, before they look at the status: the second one waits for the first and decides on what it saved, or answers 404 when the form is gone. One order of locks everywhere: the accounts (`organisations.grants`, by id), the person (leave only, `leave.service.lock_person`), the form, then its approval. Tests: `tests/hr/test_form_locks.py`, `tests/hr/test_exchange_participants.py`.
- **A form and the deletion of an account.** Filing, editing, sending and deleting a form takes the sender's account first (a permit also that of the person it is for, `grants.refuse_deleted_account`): it waits for a deletion that is running and is then refused (409). A decision takes the accounts of whoever asked and whoever decides (`workflow.service.apply_workflow_action`); a deleted person decides nothing. The deletion does not close the open requests of whoever asked: a superuser or an approver named on the step can still decide, an approver by role is refused, as for anybody whose employment has ended. A notice reads the name after that wait. Tests: `tests/hr/test_deletion_takes_turns.py`.
- **Concurrent decisions.** After locking the approval, a decision reads the form again. Timesheet submission, draft deletion and approval without a workflow check access before locking the timesheet and check its current status under the lock. Tests: `tests/hr/test_one_answer_at_a_time.py`.
- **Filed about somebody else.** The lists of absentee reports and parking permits, the history of a permit and the signed copies show a person the forms about themself always, and those they filed or signed about a colleague only while they work for that organisation (`organisations.works_where_filed`; a transfer inside it changes nothing). A shift exchange needs both people, and every co-approver, to work in its department on the day it is saved or decided, and its rule check opens to the two people only while they do (`organisations.working_in_department`). Tests: `tests/hr/test_filed_forms_follow_employment.py`.
- **No safety data:** `hr` (and the `staff` directory) never imports `cases` or `incidents`. ICAO Annex 19 protects safety reports from use against the people who file them (ADR-0079 decision 9). `NEVER_IMPORTS` in `src/module_layers.py` holds the rule and `tests/test_module_boundaries.py` enforces it, with no allowlist.
- **Organisation boundary:** records are scoped by organisation/department (`docs/hr/organisation-boundary.md`). Use `src.auth.policy.can_act_on_user…` for cross-user access; never trust a client-supplied user or department ID.
- **Declared state machines.** Workflow instances (`workflow/transitions.py`, which also maps the request status they mirror), timesheets (`timesheet/transitions.py`), clock punches (`attendance/transitions.py`) and roster periods (`roster/transitions.py`: publish, close, the refusal messages and `EDITABLE`; `RosterPeriodPublic.allowed_actions` is computed from it and is what the duty roster screen reads) each have one declared table. Every status write goes through that module's `move_*` function. Roster periods that staff can see are `roster.models.ROSTER_VISIBLE_PERIOD_STATUSES`; do not copy the pair. Tests: `tests/hr/test_*transitions.py`, `tests/hr/test_roster_visible_statuses.py`.
- **Change history:** models registered in `hr/audit.py` (`registry.track`) are audited automatically on flush. Register new HR models that hold personal or approval data; mark sensitive fields. Daily status reports, attendance and shift exchanges are read by the department they were filed in (`_reads_where_filed`), not the one their owner works in now. A name on an approval opens the history only on the approval the form points to now, never on an earlier round, and only while that person may open the approval's detail page (`_named_on_current_approval`). An approved correction leaves the attendance pointing to the correction's approval, which counts as its own. A form returned for changes opens to nobody through its approval until it is sent again. The history of a timesheet is read by whoever may open the timesheet now (`_may_read_timesheet`). A shift exchange that is a draft or returned for changes is read by its author only, whoever decides exchanges. Tests: `tests/hr/test_form_history_readers.py`, `tests/hr/test_exchange_participants.py`.

### Review keys, punches, documents, self-read, notifications and duty roster

- **Timesheet and phone-punch review keys (#3424, D5, #4329):** `timesheet.approve` approves, on the timesheet route and on the generic `apply_workflow_action` route alike (a user named via `required_user_id` at the step acted on is exempt; migration `timesheetapprovegrant20270104` copies the key to acting roles on timesheet stages); rejecting or returning a timesheet through `apply_workflow_action` needs `timesheet.review.reject` or `timesheet.review.return` on top of `workflow.instance.action` and the step check (`TIMESHEET_ACTION_KEYS`; cancel of a timesheet or attendance review finalizes as a rejection, so it needs `timesheet.review.reject` too; a user named on the current step via `required_user_id` acts at it without the key); phone punches need `attendance.punches.approve` or `.reject` (the listing takes either), and the review scope reads assignments of the action's own key. `workflow.instance.action` and `can_act_on_user` are unchanged (who counts as an approver is a later slice). Migration `timesheetreviewsplits20261224` copies the four keys to every `timesheet.approve` role; default roles hold them via `TIMESHEET_REVIEW_SPLIT_KEYS`. Tests `tests/hr/test_timesheet_review_keys.py`, `tests/test_timesheet_review_split_migration.py`.
- **Terminal punches (ADR-0040):** `attendance/terminal_service.py` imports a fingerprint or fob export. Only the device user ID and the punch time are stored, never biometric data. Every write is made as the employee through `save_attendance` (the phone-punch path), and only after the HR actor passes `timesheet.submit.proxy` and `can_act_on_user` for that employee; otherwise the punch is REFUSED and nothing is written. A refusal does not stop the upload, and REFUSED punches are decided again by reprocess. Departures use the midpoint between the open shift's end and the next rostered start; arrivals must not be nearer the end, and wait while an earlier punch of the same device is UNMAPPED or PENDING (never NO_SHIFT, which would chain). One scan at a seamless handover opens the next shift and leaves the earlier record open for HR. Re-runs are idempotent by (department, normalised terminal label, device ID, punch time). Each punch is its own transaction (save_attendance commits). Parser: `terminal_parser.py`; tests `tests/hr/test_terminal_*.py`.
- **Form sheets:** `signatures/forms.py` is the one frame for the GAA form PDFs (preview, signed copy, blank). A form stays on one A4 page where it can by stepping text down to 7.5pt, and otherwise runs on with table headings repeated. A signed copy shows only the signer's own signature and decisions its snapshot holds; stored PDFs are never rendered again. `GET /hr/forms/{form_type}/blank-pdf?department_id=` prints an empty sheet for someone who holds the key that files it and works in that department. Tests: `tests/hr/test_form_sheets.py`.
- **Document files (#2922):** a new document is a PDF or an image (PNG, JPEG, WebP, TIFF; `ALLOWED_CONTENT_TYPES` in `documents/service.py`). `documents/sniff.py` checks magic bytes and the file extension against the declared type on upload (stdlib only). A refused type or extension names the accepted formats; a content mismatch asks the person to save or export the file again. Downloads read `STORED_CONTENT_TYPES`, which also holds the Office types of documents filed earlier: they stay as they are and keep their extension. Never shorten that map while a stored document uses the type. Formats, and when a content-scanning service is reconsidered: [ADR-0091](../adr/0091-hr-document-formats-and-content-scanning.md). `GET /hr/documents/{id}/download` redirects to a presigned URL that signs `attachment` with an encoded safe name and the stored type, (the `nosniff` header on the redirect is not a protection; the signed attachment and type are), and writes an audit entry (`download`, ids only). Tests: `tests/hr/test_document_hardening.py`.
- **Self-read:** `GET /hr/me/employment` returns only the caller's own live employment and leave balances for one organisation, plus `leave_note_required_types` (`leave.models.NOTE_REQUIRED_LEAVE_TYPES`, the one list of types that need a reason; staff apps read it, never copy it, #3725). It takes no user ID and has no superuser shortcut (`docs/api/contracts.md`). `GET /hr/me/work` names the caller's workplace, job and active supervisor and nothing else; it is the one HR route an account-app session may call (`OwnAccountAnyUser`). `GET /hr/leave-requests/me?organisation_id=` follows the same rule for own leave requests.
- **Notifications:** HR events are declared in `hr/notifications.py` and sent via `src.notifications.service.notify` inside the same transaction. `roster.published` goes to staff on a roster at first publish; `roster.changed` (#3869) goes to the staff whose shift changed when assignments of a published period are saved (`bulk_upsert_roster_assignments`; not the editor, not unchanged cells, not drafts). `GET /hr/rosters/periods` returns `caller_actions` (edit, publish, close) from `roster/service.caller_roster_actions`, the same department-scoped checks the writes make, so screens hide controls the server would refuse.
- **Notification links (#4265):** `hr_link` in `hr/notifications.py` turns a portal path into an absolute page of the HR app (`HR_APP_URL` + `/<org slug>` + page, from `HR_APP_PAGES`). It keeps the portal path while the feature flag `hr-app-notification-links` is off for the organisation (the owner switches it on only once hr.barrels.gd answers), when `HR_APP_URL` is empty or a localhost address outside local (deploy compose sets `HR_APP_URL` on the API and the worker; a process without it falls back to the localhost default), or when the HR app has no such page (`/hr/approvals`, `/hr`). Role holders (HR officers) never get an owner's `me/...` page: document and parking reminders send the owner the HR page and officers the portal; training sends officers and the supervisor `/training` and the owner `/me/training` (`page=` of `hr_link`); `workflow.final_approved_hr` and `exchange.requested` stay on the portal (`_notify_owner_and_officers`). `dispatch.link_url` passes an absolute link only for the portal or a registered app origin, else drops it. Add a page to `HR_APP_PAGES` when the HR app gains its equivalent (leave approvals: #4498).
- **Training matrix and read and sign (#1890):** `training/validity.py` holds the one rule for how long training counts (pure functions; the matrix and `sweep_training_expiry` both use it). `training/requirements.py` and `training/matrix.py` store no status. `read_sign/` keeps document, version, audience and receipt; the file is an `employee_document` row with `user_id` NULL and category OTHER, which no `documents` route or sweep shows. `read_sign/audience.py` says who a version is for; the service and `sweep_read_sign_newcomers` both use it. Publish through `documents_service.organisation_files()` and commit inside it, so a failed save removes the stored file. Rules in words: `docs/hr/training-records.md`.
- **Lessons that colleagues teach each other (#1890):** `training/lessons.py` (lessons and paths of a department) and `training/levels.py` (who came how far). `may_give` in `levels.py` is the one rule for who may record which level; the write and the page both use it. No key is needed by somebody whose own newest level in the lesson is `can_teach`, so that level is given only by `hr.training_levels.record`. Entries are never edited, only withdrawn, and never by the person they are about. `training/checks.py` holds the check questions' results (questions and answers are a JSON column of the lesson, left out of the change history, and the answers leave the API only after somebody has answered); `training/course_file.py` loads a course file; `training/lesson_record.py` reads one person's record for an audit, by the lesson's department. The text of a lesson (`body`) is written in the app and kept in the database; a recording is only a link (`recording_url`). Lesson texts and recordings of an organisation never go into this repository; tests use invented lessons. Tests: `tests/hr/test_training_lessons.py`, `tests/hr/test_training_checks.py`.
  - Lesson and path reads return `updated_at` with microseconds. Send that value back on lesson, text and path updates. A stale value returns 409 after the row is locked.
  - Path saves and lesson endings take the department's course lock before child rows. Path saves hold selected employment rows through commit so a concurrent transfer is checked before membership is written.
  - Course-file checks return `checked` only on success. Send it with `save: true`. The API checks the same department, lessons, questions, title choice and database lessons, including ended ones, under the course lock. A missing or stale check returns 409. Draft questions are left out, and duplicate lesson numbers and questions for missing lessons are still errors.
  - Level posts require a UUID `submission_id`. After checking access, a retry by the same recorder with the same details returns the first entry, even if withdrawn or overtaken. Changed details return 409. Advisory locks serialize recordings for the learner and, when recording without the key, the trainer. The active lesson and employment are read again and held with `FOR SHARE` while saving.
  - Answer posts hold the lesson with `FOR SHARE` and return the score of the attempt just saved, with a separate count of tries. The `own_only` progress query fetches only the caller's histories.
  - Employee search uses lesson-only history only while `hr-training-course` is on. Downgrading the lesson, text or check migrations refuses to drop recorded data and reports the counts.
- **One phone number (#2732):** `user.contact_phone` (the Account number) is the only stored number that Account and reminders use. `PATCH /hr/profile/me` (`profile.phone`) saves a Grenadian local form or a valid E.164 number there and clears `user_profile.phone`. Any other text is kept as typed in `user_profile.phone` and the Account number is left alone; nothing is refused. `identity.phone` shows the Account number, and `user_profile.phone` only while the account has none. Logic: `hr/service._save_hr_phone`, `utils/phone.grenada_local_phone`. Tests: `tests/hr/routers/test_contact_phone.py`.
- **GMS duty roster for notifications:** `roster/duty.py` (`gms_duty_roster`) tells staff notifications who is on shift now in a GMS department (published or closed periods; work shifts only; a shift with no printed hours covers its day, one ending at or before its start ends the next day). It is installed into `notifications.gms` through `registrations` in `src/hr/register.py` (#2873). Tests: `tests/notifications/test_gms_sweeps.py`.
- Permission keys (`roster.*`, `timesheet.*`, `leave.*`, `calendar.*`, …) are declared in `src/hr/register.py`; default roles stay in `src/auth/permissions.py`.

## Ending employment
- **Action keys (#3424).** A transfer needs `hr.employment.transfer` and a status or end-date change needs `hr.employment.end`, both over the person and in addition to `hr.employment.manage`; roster publish and close need `roster.period.publish` and `roster.period.close` in the department. Default roles and the migration give them to every holder of the broad key. A same-department grade change on `PUT /hr/setup/staff/{id}` needs `hr.employment.grade` (#4134; granted to every `hr.setup.manage` holder by migration `hremploymentgrade20261227`; tests in `tests/baseline/test_hr_setup_scope.py`). Tests: `tests/hr/test_employment_roster_action_keys.py`. Removing someone's profile photo (`DELETE /profile-images/org/{id}`) needs `hr.profile_photo.remove` over the person and no longer `hr.employment.manage` (#3424; migration `hrprofilephotoremove20270112` copies it to every holder of the broad key; tests `tests/profile_images/test_profile_photo_remove_key.py`); a custom role given `hr.employment.manage` after this release does not get `hr.profile_photo.remove` with it, so grant it separately. The other way round, taking `hr.employment.manage` off a role no longer takes photo removal away: take `hr.profile_photo.remove` off as well. Shift types need `roster.shift_types.manage`, adding, loading and editing public holidays `roster.holidays.manage`, and removing one `roster.holidays.remove`, each instead of `roster.manage` and only through a role held without a scope, because every organisation shares these lists (`roster/service.require_shared_catalogue`; migration `rostersharedkeys20270113` copies them to every holder of `roster.manage` except the two department authority roles, which could never change them; tests `tests/hr/test_roster_shared_catalogue_keys.py`). They follow the same two rules: a role given `roster.manage` later does not get them, and taking `roster.manage` off a role does not take them away. Clock point routes also need `attendance.sites.manage` and terminal routes `attendance.terminals.manage`, both beside `roster.manage` over the department (migration `attendancekeysplits20270103`; tests `tests/hr/test_attendance_action_keys.py`).
- **One status writer.** Every change of `EmploymentRecord.status` goes through `baseline/employment_status.set_employment_status`: the HR route (`update_employment_for_user`), staff offboarding (`baseline.service.offboard`) and the daily job. Any change ends the user's live assignments of every scope (except the SELF-scope `staff` role and `account-member`, #2361) in that organisation, with audit entries (`auth.assignments.end_assignments_for_employment`). Reinstating does not restore them. INACTIVE is therefore permanent for roles: do not use it for temporary leave or suspension. `PATCH /hr/employment/{user_id}` passes `console_guard` so a transfer, a status change or setting an end date (any day) that stops a console role needs console step-up (#3344); it locks the user row, then the employment row. The reverse needs the same step-up (#3347, #3453): a change that takes the record from not live (not ACTIVE, or past its last day) to live puts console roles back in effect, so clearing or moving a past end date forward, setting it to today, or status back to ACTIVE needs it, alone or together in one request. Like every console step-up (ADR-0070) it is asked of a superuser only; a delegated HR administrator is never asked. Reactivating the account itself (`PATCH /auth/users/{id}` `is_active: true`) is gated separately in `auth`. The caller decides `organisation_wide` (ALL-scope roles); a department-scope HR admin passes `False`, and the route refuses (403) any status change of someone who holds a live ALL-scope assignment (#3352), so nothing organisation-wide is left paused by them. Plain global `user_role` links count as organisation-wide for this refusal when the change flips liveness (ACTIVE to not ACTIVE or back): they pause and come back without step-up, so a department admin gets 403 (#3627; any end-date edit is refused the same way; tests in `tests/hr/test_employment_transfer_roles.py`).
- **End date.** `EmploymentRecord.end_date` is the last day of employment (nullable; CHECK not before `start_date`; merged-value validation in `baseline/staff_validation.validate_service_facts`). The end date is the last day of employment: roles work through that whole day and end at midnight after it (Grenada time, `utils/timezones.local_today`, never UTC). Once the end date is before today the record counts as ended: `EmploymentRecord.is_live` and `models.live_employment_clause` drive `auth.policy._active_assignments`, `auth.access.effective_roles` and delegated grants. Access stops on the date, before any job runs.
- **Daily job.** `end_due_employment_records` (worker, 04:10 UTC = 00:10 Grenada) sets ACTIVE records whose end date is before today (Grenada) to TERMINATED with organisation-wide authority. Each record runs in its own savepoint, so one failure leaves the others committed; failures are logged by employment id and the run is then reported as failed. The TERMINATED change itself is audited by the `EmploymentRecord` listener. Idempotent: only ACTIVE rows match, so a second run changes nothing. Tests: `tests/worker/test_employment_end_job.py`.
- **Changing an end date** (setting, moving or clearing it) on someone who holds a live ALL-scope assignment needs organisation-wide `hr.employment.manage`, the same as a transfer: otherwise 403 and nothing changes. A department admin is also refused (403) when the person holds global `user_role` links that the end-date change would pause or restore (#3627); only org-wide admins may. With neither, a department admin who may edit the record can set, move or clear it. Tests: `tests/hr/test_employment_end_date.py`.
- **Status change** (INACTIVE, TERMINATED or reinstatement) of someone who holds a live ALL-scope assignment needs organisation-wide `hr.employment.manage`, the same as a transfer (#3352): otherwise 403 and nothing changes. Superusers are unaffected. Tests: `tests/hr/test_employment_transfer_roles.py`.
- **Reinstating** with an end date that is before today (400) until the date is cleared or moved, otherwise the next run would end the record again.
- **Department transfer.** Changing `department_id` to another department ends every live non-baseline assignment in that organisation (audited); an administrator re-grants at the destination. Same-department edits end nothing. A person who holds a live ALL-scope assignment can be transferred only by someone with organisation-wide `hr.employment.manage` (`has_organisation_wide_hr_authority`); anyone else gets 403 `HRPermissionDeniedError` and nothing changes, including the status. Tests: `tests/hr/test_employment_transfer_roles.py`.
- **Deleted record.** No code path deletes an `EmploymentRecord`, and account deletion never does either: `auth.service.delete_user` anonymises the account (ADR-0058, #1375), so employment, pay, leave, attendance and document rows stay and point at the anonymous user. A person cannot delete their own account while any employment record has not ended (403 from `DELETE /auth/users/me`): no end date, or an end date today or later, whatever the status (owner decision, 14 Nov 2026). Only a record whose end date has passed lets them delete the account; HR ends the employment first. If a delete path is ever added, it must end the roles in the same transaction through `set_employment_status`.
- **Personal details on deletion (owner decision, 14 Nov 2026; ADR-0058 section 7).** Deleting an account clears `user_profile` emergency contact, phone, gender and nationality, always. Date of birth and `user_address` are kept for a person who has or had an employment record, for 6 years after employment ends (provisional, pending GAA's confirmation), and deleted for anyone with no employment record. The scheduled removal is the worker job `clear_former_staff_personal_details` (03:50 UTC, `hr/retention.py`, #1431): for anonymised accounts whose every employment record has an end date and whose latest end date is more than `FORMER_STAFF_PERSONAL_DETAILS_RETENTION_YEARS` (6, in `hr/constants.py`, the one place to change it) before today in Grenada, it clears `date_of_birth` and deletes the `user_address` row with core statements, audited with ids only. Tests: `tests/hr/test_retention.py`. Both tables are audit-tracked, so the deletion uses core statements to avoid writing old values into the audit. The clearing is HR's account deletion step (`account_deletion.py`, listed as `account_deletion` in `register.py`; auth runs it after access ends, #2873). Tests: `tests/auth/test_account_anonymisation.py`.
- **Known gap.** Roles stop at midnight after the end date, but other `status == ACTIVE` checks (roster, timesheet, leave, baseline readiness, notifications, supervisor validation) see an ended employment only after the daily job has run, up to about a day later. Named workflow approvers are checked live (`workflow/service._named_actor_in_organisation`). Role-based workflow steps are gated through the roles, which are already live, so they need no separate change.
- A user cannot change their own employment status. A self-transfer is not special-cased: the person's own roles end, and their own authority is only what their destination scope allows.

## Payroll (`payroll/`)
**Owner:** Barrels Grenada engineering, for GAA. HrPlus stays GAA's payroll of
record; this module produces **input quantities**, gross pay, deductions and
payslips for it, and a reconciliation trail.

### Invariants
- **No NIS number or bank account is stored,** logged or exported. Rates, amounts
  and tax live in the dated tables below, behind their own permission keys
  (`hr.payroll.rates.manage`, `hr.payroll.read.amounts`).
- **Pay items are organisation data.** Rules live in `pay_item.params`, never in
  code. GAA's items are loaded once by `catalogue.py` (SetupStep marker
  `payroll:gaa-pay-items:v1`), all PROVISIONAL with a memorandum reference; every
  other organisation starts with an empty catalogue.
- **Only approved attendance counts.** An `AttendanceRecord` whose current
  workflow instance is APPROVED and whose departure is recorded. The legacy
  `TimesheetEntry.overtime_hours` is ignored.
- **Lines change only while OPEN.** The `pay_line_locked` trigger refuses any
  insert, update or delete once the period is IN_REVIEW or later. A change to
  attendance in an approved period becomes REVERSAL + REPLACEMENT lines in the
  ADJUSTMENT run of a later open period (`service._adjustments`).
- **Computation is idempotent.** Computed lines are keyed by `source_key`
  (`att:<attendance>:<item>`, `adj:<attendance>:<item>:<kind>`); recomputing with
  unchanged inputs changes no row. Computed lines are bulk writes; one
  `pay_period_computation` audit entry records changing computations and each
  preparer's first computation, including one that leaves the lines as they are.
- **Calendar moves.** Computation checks approved pay lines on every calendar.
  Each salary line records the days it covers. Older salary lines use their
  saved first day and fraction. Finish outstanding pay and resolve known gaps
  before moving someone, including through a change of default calendar. The
  move check skips upcoming periods opened in advance with no computation or
  lines. Attendance adjustments use the person's current calendar assignment.
  A shift already paid there can be corrected there even if its date falls in
  another calendar's period. A shift recorded in any locked period on another
  calendar counts as settled, including a late replacement. Submission and
  approval check for the same salary days or shifts in other periods. If
  one is awaiting review, finish that review first. Days and shifts in returned
  periods are eligible again. A late correction that belongs to another calendar
  is flagged for review.
- **Pay warnings.** The preparer sees the names and dates for salary before
  starting work or after leaving, unpaid leave, and uncovered salary days or
  approved shifts. Missing salary days include the gap from basic pay or hire,
  whichever is later, to the first salary line, but never a day before the
  organisation's first pay period. A revised approved shift is
  flagged when its current quantities differ from the quantities recorded for
  that shift. Submission requires acknowledgement of the current warnings.
  The audit entry stores the warning count and version. Warnings keep the
  calculated figures intact.
- **Two people.** Submitting starts a `PAYROLL_RUN` workflow on the calendar's
  approving department with self-approval off. The generic workflow action and
  instance-create endpoints refuse `pay_period`; approve and return go through
  `/hr/payroll/periods/{id}/approval|return`, which check `hr.payroll.approve`
  (organisation-wide) and, for approve, an MFA-verified session. Both requests
  can name the submitted workflow instance the reviewer saw (`workflow_instance_id`);
  another one is refused. The HR screens always send it. Anyone who computed
  the period or added or removed a line is excluded from reviewing it.
  When the API reports a review conflict for the caller
  (`PayPeriodDetail.review_blocked_by_caller`), both HR screens tell them
  someone else must approve.
- **Access.** `hr.payroll.read.department`, `.prepare`, `.approve`, `.export` are
  granted to no default role. Reading is department-scoped (ALL or DEPARTMENT
  assignments; SELF grants nothing); prepare, approve and export need ALL scope.
  A period in an organisation without payroll access is a 404. Export needs an
  MFA-verified session and writes a `pay_period_export` audit entry with counts.
- **Overtime bands.** `OVERTIME_BAND` items name a `band` as the roster rules name
  it (the multiplier: "1.5", "2", "3"). `overtime.RosterOvertimeBands` reads
  them from `roster.overtime_service.attendance_bands` (time outside the rostered
  shift, and whole holiday or rest days); payroll never repeats the band maths.
  The roster computes bands on read, so payroll copies them into pay-line quantities
  at computation and the lines lock at submission. Manual band lines are refused
  where the employee's department computes bands, and allowed with a reason
  where it does not.
- **Known limit of the profile and shift-default checks.** `period_conflict`
  excludes whoever made the *last* edit to a pay profile or a department's
  shift-worker default (`updated_by_user_id`). Earlier editors are in the change
  history (`/audit/payroll_settings`) but are not checked automatically; the
  approver's own pay and every line they added are always checked.
- **Logs and Sentry:** IDs and counts only, never names, quantities or reasons.

### Gross pay (slice 2, `gross.py`, `pricing.py`)
- Money is integer minor units (XCD cents), Decimal arithmetic, rounded half-up
  per line (the billing pattern). Totals are sums of rounded lines.
- `employee_basic_pay` is dated: SALARIED (monthly basic) or HOURLY (hourly rate),
  plus standard monthly hours. `pay_item_rate` is dated: HOURLY_MULTIPLIER, or
  FIXED_AMOUNT with optional guaranteed hours (call-out: $40 + 4 h at 1.5,
  the 1.5 assumed). An open-ended earlier row ends the day before a new one.
- Pricing runs at the end of every computation and is frozen with the lines.
  A line with no rate or no basic pay has `amount_minor` NULL, never 0. Salaried
  base hours are covered by the BASIC line. Reversals take the negated recorded
  amount. A retroactive basic change is not adjusted automatically.
- `hr.payroll.read.amounts` (organisation-wide only) is the only way to see money:
  `PayLinePublic` has no money fields (tested). Every organisation-wide read of
  pay amounts also needs a fresh step-up (owner, 16 Dec 2026, #3934):
  `/periods/{id}/amounts`, `/pay-summary`, `/rates`, `/basic-pay`,
  `/statutory-tables`, `/employee-deductions`, another person's payslip list
  and PDF, and the bank and GL exports. `access.require_step_up` runs after the permission check (a person
  without the key is not asked to step up) and on the session's own app
  (`hr`, `/auth/sessions/me/step-up`); own payslips and deductions need
  two-step sign-in only. Tests `tests/hr/test_payroll_step_up.py`
  (`real_step_up`). Passkey-only staff cannot step up in `hr` yet. `hr.payroll.rates.manage` writes
  need MFA; nobody sets their own basic pay.
- Hourly-paid staff on a calendar longer than fortnightly need an override
  reason, including when a profile uses the default calendar. When a preparer
  without amounts access leaves the reason empty, the stored reason counts if
  the employee stays on the same calendar, including when switching to the
  default assignment for that calendar. A move to another monthly calendar
  requires a reason in the request. To make a monthly calendar the default,
  first assign hourly-paid staff to their own calendars. The GMS Admin pay
  profile shows the override reason field when the selected calendar or the
  default it inherits is monthly.

### Deductions (slice 3, `deductions.py`, `statutory.py`)
- Generic dated tables per organisation: `tax_table` + `tax_band` (ANNUALISED:
  period pay x periods a year, less the allowance, through the bands, back to a
  period; 12 or 26 periods), `social_insurance_scheme` (employee and employer
  rate; per-period ceiling: monthly, or weekly x 2 per fortnight unless
  `fortnightly_ceiling_minor`), `deduction_type` (percent of basic or gross,
  fixed, split premium) and `employee_deduction`. A type that requires
  authorisation is never deducted until the employee's authorisation is recorded.
- Deduction lines are computed with the period while OPEN and locked by the
  same trigger as pay lines. Each line is identified by person, category and
  code. Enrolments for the same person and deduction need separate date ranges.
  An enrolment missing its required signed reference can overlap a new signed
  enrolment and is excluded from computation. A personal amount is accepted for
  a fixed deduction. Tables are immutable apart from their rule state.
- Before submission, everyone with priced pay must have both income tax and
  social insurance calculated. Quantity-only periods can still be submitted,
  approved and exported as hours.
- **HARD RULE:** `issue-approval` refuses while any income tax or social
  insurance table a period used is PROVISIONAL now (live state), or any line is
  unpriced. A normal-hours line is covered when an actual salary line pays its
  work date. A reversal of those hours still stops issuing when its
  replacement has an amount, because the salary already paid them. The preview is labelled "Provisional figures". OWNER_CONFIRMED counts
  as not provisional (PAYE, from a real GAA payslip; HR still verifies).
- GAA seed (marker `payroll:gaa-statutory:v1`): PAYE EC$36,000 allowance, 10%
  on the first EC$24,000 then 28% (OWNER_CONFIRMED; the conflicting 15%/30%
  source is noted); NIS 6.25%/7.25% for 2026 and 6.50%/7.50% from 2027, ceiling
  EC$5,200 a month / EC$1,200 a week (PROVISIONAL); pension 5%/5% of basic,
  health 40/60 split premium, union dues (all PROVISIONAL, authorisation needed).

### Payslips and files (slice 4, `payslips.py`)
- Issue approval creates every payslip in the same transaction (an itemised
  statement is required for each payment: Employment Act ss. 47-48, secondary
  source). A payslip is a JSON snapshot plus an HMAC-SHA256 of its canonical JSON
  under a key from `PAYSLIP_HMAC_KEYS` (`payroll/config.py`; docs/env.md); the row
  stores the key id, so rotation keeps old payslips verifiable. No key configured:
  issue is refused (fail closed); a stored key id that is no longer configured: a
  409 naming the id. The PDF renders from the snapshot after the hash check.
  `payslip_append_only` refuses updates and deletes.
- Staff see their own payslips with `hr.payroll.read.self` (granted to no role).
- Bank and GL CSVs: organisation-wide export key, MFA, audited; columns and GL
  account codes are per-organisation settings. **Bank account numbers are not
  stored** (no field-encryption helper exists for them; the TOTP Fernet keys must
  not be reused for bank data): the bank column reads NOT STORED.

### Rules (all provisional, parameters in the GAA catalogue)
- Base hours: arrival to departure (`hours_basis` ELAPSED, the memorandum's
  8 hours inclusive of lunch) capped at `standard_hours`.
- Shift premium: hours inside the local 21:00–06:00 window; breaks not deducted.
- Public holiday: hours inside a `PublicHoliday` local day. Base is not reduced.
- Meal: shift worker more than `shift_worker_beyond_hours` past
  `shift_worker_standard_hours`; non-shift worker departing after
  `non_shift_departs_after` on the shift's own date. One per shift.
- Call-out and call-out meal: MANUAL lines with a required reason.
- Shift worker: `employee_pay_profile.shift_worker`, else the department default.

### Tests
`tests/hr/test_payroll_inputs.py` (the eleven acceptance checks, through the API),
`tests/hr/test_payroll_rules.py` (pure rule edges), `tests/hr/test_payroll_gross.py`
(gross pay), `tests/hr/test_payroll_deductions.py` (deductions),
`tests/hr/test_payroll_payslips.py` (payslips and files). Synthetic data only.

## Roster rules
- Rules are data: `roster.RosterRuleSet` (organisation default, department rows replace it; built-in `rules.DEFAULT_RULES` when none). Edit with `roster.rules.manage` (HR admins; organisation rows need organisation-wide scope). Union coverage and worker type live on `EmploymentRecord` (`union_covered`, `rule_worker_type`) and are edited only through `PUT /hr/rosters/employees/{id}/rule-profile` with the same key, never by the employee themselves.
- Every path that changes scheduled or worked time must call the shared checks and `rule_service.enforce`: publish and published-roster edits (`roster/service.py`), exchange approval, leave/absence cancellation, timesheet and attendance approval (`roster/change_checks.py` via `workflow/finalize.py`). A break raises `RosterRuleWarningsError` (409) unless `rule_override_reason` is given; the override is stored in `RosterRuleOverride` and the record's change history. Report only breaches the change introduces (`rules.introduced`), except at publish.
- Worked hours are the shift span minus `ShiftCatalog.break_minutes` (`expansion.worked_shift_hours`); never use the raw span for limits or bands. Every route that can raise the warnings wraps its `responses` in `roster.schemas.with_rule_warnings` and takes an `OverrideReason` field.
- Overtime bands (`roster/overtime.py`, `overtime_service.py`) are hours only and computed on read. Readings and open questions: `docs/hr/roster-rules.md`. Do not copy agreement text into the repository.
- Tests that publish fixture rosters not about rules pass `rule_override_reason`.

## Splitting `payroll/service.py`

`payroll/service.py` is far larger than a module should be and is deliberately not split on its own (`docs/agents/advisory-audit.md`). It imports `deductions` and `gross` at module level, while `deductions`, `gross` and `payslips` import `employee_name` and `_line_columns` back from it inside functions to avoid an import cycle. The next task that changes one of the groups below moves that group into its own module first, in a commit with no behaviour change:

- **Catalogue and calendars:** `list_items`, `list_calendars`, `create_calendar`.
- **Profiles and department settings:** `list_profiles`, `update_profile`, `list_department_settings`, `update_department_setting`.
- **Periods:** `create_period`, `list_periods`, `period_view`, `allowed_actions`, `period_detail`.
- **Computation from attendance, roster and holidays:** `approved_shifts`, `shift_quantities`, `_sync_run`, `_adjustments`, `compute`.
- **Manual lines:** `add_manual_line`, `delete_manual_line`.
- **Workflow:** `submit`, `approve`, `return_for_changes`, `finalize_review`.
- **Export and close:** `export_csv`, `close`.

Move `employee_name` and `_line_columns` to a small shared module first: that removes the function-level imports and lets the other groups move without a cycle.

## Leave rules

- **Days requested (#3725).** `leave.service.validate_days_within_range` refuses days above what the dates hold, on create, every draft update and again at submit on the stored values (so a 0-day draft cannot be raised later). With a published roster covering the dates the cap is work days plus days already rostered as LEAVE (HR rostered them for this absence) plus provisional vacation holiday extras; OFF days and public holidays do not count. Without a roster it is the calendar days. A range over 366 days is refused ("Date range must not exceed 366 days"), intended. Update and submit also run `require_ready` on the request's department, so a draft cannot be moved to another department's approvers. Tests: `tests/hr/test_leave_days_cap.py`.
- **No overlapping leave (#3866).** `leave.service.validate_no_overlap` refuses (409, body `code: leave_overlap`) dates that another request of the same person holds, on create, every draft update and at submit (`exclude_id` skips the request itself). Only SUBMITTED and APPROVED hold dates, whatever the leave type; DRAFT and RETURNED are private working copies and do not block (so an abandoned draft never traps the person, and two drafts may overlap until the second is submitted), while REJECTED and CANCELLED release their dates. The person's user row is locked first so concurrent requests cannot both pass; update, submit and delete lock the person first and then the request, so the status they check is committed. `POST /hr/workflow/instances/{id}/actions` refuses SUBMIT of a DRAFT or RETURNED instance of any form-backed type (`workflow.service.FORM_BACKED_ENTITY_TYPES`: leave, shift swap, absentee, status, parking, timesheet, attendance, correction, pay period; #3878), so the form's own checks always run. Internal submits (`require_actor_permission=False`) are unaffected. Test: `tests/hr/test_workflow_draft_guard.py`. The 409 is documented on the create, update and submit routes. Tests: `tests/hr/test_leave_overlap.py`.
