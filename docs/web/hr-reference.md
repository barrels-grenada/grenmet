# HR app reference

**Status:** Active reference  
**Owner:** Barrels Grenada engineering  
**Last updated:** 2026-12-19

How the HR app works, moved unchanged out of `apps/web/hr/AGENTS.md` so agents load it only when they work on that area. The AGENTS.md file keeps the rules in short form and says which section to read. Paths without a folder are under `apps/web/hr/`. Keep this file current in the PR that changes the behaviour.

Port **3016**. Host `hr.barrels.gd`: deployed on Cloudflare Workers, no public address yet. Barrels
HR is a separate multi-organisation app: the organisation is in the path
(`hr.barrels.gd/<orgSlug>/...`). HR screens still live in `apps/web/gaa-admin`
(`/hr`) until a later slice moves them here; the portal's HR dashboard links here when `HR_APP_URL` is set (#2273). Redirects of old portal paths wait until each screen is live in production. Backend and contract:
`apps/api/fastapi/src/hr/AGENTS.md` and `docs/api/contracts.md` ("HR organisation
ownership").

## Auth pattern

- Single sign-on (ADR-0017): `/auth/start` hands off to auth.barrels.gd,
  `/auth/callback` redeems the one-use code with `HR_SSO_CLIENT_SECRET`,
  `/auth/logout` ends this app's session only. Registry key `hr`, staff scope
  (`apps/api/fastapi/src/auth/apps.py`). The callback answers 503 while the
  secret is empty, so sign-in is off.
- The session is a host-only `HR_SESSION_COOKIE_NAME` cookie (default
  `hr_session`). `src/lib/session.ts` exchanges it for an app-scoped access token
  on the server. FastAPI checks that token on every call.
- `src/proxy.ts` is closed by default. Only `/signin`, `/auth/*` and
  `/api/health` pass without a cookie. Every other page needs a session.

## Organisations

- `src/lib/hr-organisations.ts` (server-only) reads
  `GET /api/v1/hr/me/organisations` with `authApiFetch` and the generated Zod
  schema. The list is decided by FastAPI from live employment and role
  assignments; the app never builds it.
- `/` is the organisation picker. Each organisation links to `/<slug>`. An empty
  list is the "No HR access yet" state (`src/components/no-access.tsx`). It is not
  an error and is not reported.
- `/<orgSlug>` only shows an organisation from the person's own list. Any other
  slug gets "No access to this organisation", with the same wording whether or
  not the organisation exists.
- A failed read says "could not load" and calls
  `reportError(error, "hr-organisations")`.
- `src/lib/organisation-access.ts` is the one slug check every organisation page
  uses. Staff: `src/lib/hr-staff.ts` reads the organisation zone,
  `GET /api/v1/hr/org/staff?organisation_id=` (list) and `GET /api/v1/hr/org/staff/{userId}?organisation_id=`
  (one record with department, grade and supervisor names resolved), both needing
  `hr.staff.read` organisation-wide (#3790). A 403 is "HR administrators only"; a
  404 on the list is the same no-access wording as a foreign slug, and on the record it is
  "No staff record found" (foreign and unknown ids answer alike); neither is reported. It never looks like an empty list.
- Scope wording lives in `src/lib/organisation-scope.ts` (SELF, DEPARTMENT, ALL).

## Rules

- Types, fetch clients and Zod schemas come from `@barrelsgd/api-client`. Never
  hand-write an HR response type.
- Server Components by default. No React Query: the browser holds no API token, so a
  change is a Server Action that checks the slug first (`[orgSlug]/staff/actions.ts`,
  Add staff, `POST /hr/org/staff`, #3237). The form works with scripts off.
- Unexpected errors throw to `error.tsx` and `global-error.tsx`. A caught failure
  that shows a fallback calls `reportError` from `src/lib/report-error.ts`.
- No personal data in Sentry: pages never pass names or emails to it.
- Every form whose Server Action changes something names the account that its page was opened
  for (hidden field `page_account`, `components/account-form.tsx`; works with scripts
  off). `[orgSlug]/layout.tsx` and every page each say whom they were read for
  (`OrganisationPage account={…}`, or `PageAccountProvider` on the Today page and the list
  of organisations, from the page's own session), because Next keeps the
  layout after a link. The form names a person only when both are the one who opened the
  tab; after anybody else was shown it names nobody until the page is loaded again. A page
  read for another person is not shown: a notice asks to load it again. A page that was
  open already stays, with what was typed. The action starts with
  `requirePageSession` (`lib/page-session.ts`), which compares it with the
  session whose token the change would use. Another account, or none, is refused
  before any request: the message names who is signed in and what was typed stays
  in the form. A plain post (scripts off) and the payroll confirmation go to `/auth/not-done` instead, a page
  without forms that links back.
- Every `[orgSlug]/…` page draws inside `AdminShell` from `@barrelsgd/admin-kit` (ADR-0068), mounted in `src/app/[orgSlug]/layout.tsx` and `src/components/hr-shell.tsx`: sidebar, top bar with search, account menu with sign-out (`POST /auth/logout`), phone tab bar; light only (no light/dark switch or layout controls: the app has no designed dark palette and the shared `.dark` tokens would replace it). `PreferencesStoreProvider` and `ThemeBootScript` from `@barrelsgd/theme` sit in that layout; `globals.css` has the kit `@source`. The shell shows only for an organisation in the person's own list; any other slug, no session or an unreadable list gets a plain `main`, so the pages' own wording is unchanged. Pages never render their own `<main>` (`OrganisationPage` is a `div`; the frame owns the landmark and `#main-content`). Navigation is `src/lib/hr-navigation.tsx` (groups My HR, Work, HR staff; the slug is in every URL), filtered by `filterNavigation` with the person's permission keys from `GET /auth/access/me` (`src/lib/hr-access.ts`). Hiding a link is cosmetic: pages and the API check access again. A failed key read is reported (`hr-shell-access`) and leaves only the links every employee has. The key read is not per organisation, so a key held in another organisation can show a link that the page then refuses. Unknown addresses under an organisation hit `[orgSlug]/[...rest]` (404 inside the shell); `[orgSlug]/not-found.tsx` and `error.tsx` draw inside the shell, while the root ones draw their own `main#main-content` and skip link. When a new page needs a key, add its link there with `requires`.
- Styling uses shadcn semantic tokens and `@barrelsgd/ui` primitives only, with
  the navy primary button (`docs/design/gaa-admin.md`, `docs/design/account.md`).
- Env is read only through `src/env.ts`. No `process.env` in app code.

## Routes

```text
src/app/
  page.tsx                 ← organisation picker (server read)
  [orgSlug]/page.tsx       ← "Today" dashboard (#4446), checks the slug and loads three sections independently (`lib/hr-dashboard.ts`, `lib/hr-dashboard-model.ts`, `components/hr-dashboard-sections.tsx`).
    Leave waiting for approval comes from `GET /hr/workflows/instances/inbox`. The page names only requesters in departments visible through `GET /hr/departments` (`roster.view`). It counts the rest as "more waiting", including all requests if the department list is refused. Review stays in the portal.
    The pay period steps use `GET /hr/payroll/periods`. The API has no deadline, so the page shows the period's last day.
    Today's roster uses the Grenada date and reads `GET /hr/rosters/assignments?scope=department` for up to 60 visible departments, six at a time and ten seconds for all of them together. A department without an answer by then counts as not read. Only published shifts count as cover: planned ones, which roster managers also receive, are left out, and with none the section says "No one is on a published roster today". "Away" counts rostered people on leave or absent. If the limit applies or a read fails, the page shows how many departments it read successfully out of the visible total, even when it found no shifts. A refused department list hides the roster. If every roster read fails, the section shows an alert.
  [orgSlug]/staff/page.tsx ← staff list for HR admins. The badge on the list and record reads the setup `status`: `ready` is "HR details ready", `draft` is "HR details incomplete" (or "Employment not active" when no detail is missing), `inactive` is "Staff credential withdrawn" (revoked by offboarding or account deletion). It does not tell whether the employment is active or the person can sign in, so "Staff access" is left out there. Employment status appears separately on the record. The Add staff form reads grades first and the API decides access.
  [orgSlug]/staff/[userId]/page.tsx ← one staff record (`GET /hr/org/staff/{userId}`) with edits (#3846): `staff/[userId]/actions.ts` re-reads the slug, then the record from that organisation (a foreign id is refused before any write). Status: `PATCH /hr/employment/{id}` (only `status`; the API checks `hr.employment.end`, the organisation-wide rule and refuses your own). Department and grade: `PUT /hr/setup/staff/{id}` sending only department, grade and supervisor, so service facts and mailbox are never overwritten (`lib/hr-staff-edit.ts`); a same-department grade change needs `hr.employment.grade`, a move `hr.employment.transfer` (the API decides); the picker names each department (`GET /hr/setup/departments`), never its id; the grade chosen decides the department, and a new department clears the supervisor. A 403 `step_up_required` says to confirm two-step verification. Forms show to every reader and the API refuses what the person lacks; no personal data is logged or reported (`hr-staff-status-change`, `hr-staff-move`)
  [orgSlug]/me/page.tsx    ← own employment and leave balances (slug checked first)
  [orgSlug]/me/leave/page.tsx ← own leave requests (`GET /hr/leave-requests/me`), links to the form
  [orgSlug]/me/leave/new/page.tsx ← request leave: department from `/hr/me/employment`, Server Action posts `POST /hr/leave-requests` (days blank = `/hr/leave/working-days`); signs with the saved signature version (`/hr/signature/me`, consent box; saving one is still in the portal) and optional co-approvers from the own department (`/hr/departments/{id}/members`, `roster.view`)
  [orgSlug]/leave/approvals/page.tsx ← leave waiting for the person's decision: the slug is checked, then the page needs `workflow.instance.action` from `GET /auth/access/me` (without it, or when the keys cannot be read, nothing is read or drawn); `GET /hr/workflows/instances/inbox` narrowed to `LEAVE_REQUEST` items whose `organisation_id` is this organisation (`lib/hr-leave-approvals.ts`). Approve and Decline are Server Actions (`leave/approvals/actions.ts`, `POST /hr/workflows/instances/{id}/actions` with `APPROVE` or `REJECT`) that re-read the slug and the inbox, so the step comes from the API and a foreign request is refused; the API's refusal is shown in its words, anything else is an alert reported by id only (`hr-leave-approvals`, `hr-leave-decision`). Declining sends no reason, like the portal's Reject (only Return asks for one). Recording and optional review steps show only their own action ("Mark recorded", "Complete review") and cannot be declined, as in the portal. A decision redirects to `?done=approved|declined`, a fixed-text notice. Works with scripts off. Return, shift swaps, timesheets, punches and payroll approvals stay in the portal (`/hr/approvals`); the sidebar link "Leave approvals" shows only with the same key
  [orgSlug]/me/timesheets/page.tsx ← own timesheets (`GET /hr/timesheets/me`, no organisation filter; read only)
  [orgSlug]/me/documents/page.tsx ← own documents (`GET /hr/documents?organisation_id=`); each Download link goes to `[documentId]/download/route.ts`, which asks `GET /hr/documents/{id}/download` with the session token and redirects to the short-lived storage link (404 for every refusal, never a standing link)
  [orgSlug]/me/payslips/page.tsx ← own payslips (`GET /hr/payroll/me/payslips`, no organisation filter; needs a two-step-verified session, 403 explains that and shows no amounts); each PDF link goes to `[payslipId]/pdf/route.ts`, which streams `GET /hr/payroll/payslips/{id}/pdf` with the session token (private, no-store, nosniff; 404 for refusals, 429 passed through)
  [orgSlug]/roster/page.tsx ← read-only roster (#3844): departments from `GET /hr/departments?organisation_id=`, periods `GET /hr/rosters/periods`, shifts `GET /hr/rosters/assignments?scope=department` as a person-by-day grid (`components/roster-grid.tsx`); `?department=&period=` are plain links. FastAPI applies SELF/DEPARTMENT/ALL scope and hides drafts from non-managers; a 403 on departments (no `roster.view`) shows the person's own shifts (`scope=me`) instead. Under the grid (#3845), Server Actions in `roster/actions.ts` re-read the slug, department and period from the person's own lists, then call `lib/hr-roster-edit.ts`: bulk shifts (`POST /hr/rosters/assignments/bulk`, `roster.manage`), publish (`roster.period.publish`) and close (`roster.period.close`), each its own key; each control shows only when the period's status allows it (`allowed_actions`) and the periods read's `caller_actions` (the caller's `roster.manage`, `roster.period.publish`, `roster.period.close` in that department, #3869) include it; the edit form also needs the shift list (`GET /hr/rosters/shifts?include_inactive=true`). A 409 `ROSTER_RULE_WARNINGS` lists the specific warnings (`AuthApiError.body.violations`, names from the department's people), keeps the picked people, days and shift (returned in the action state as `values`), then asks for a written reason and the form is sent again. Viewers see colleagues' Leave and Absent marks (owner, 13 Dec 2026)
  [orgSlug]/payroll/page.tsx ← pay periods, read only, no amounts (`GET /hr/payroll/periods`; API decides, 403/404 = no payroll access). Prepare, approve, export and every rate/table change stay in the portal; `components/payroll-config.tsx` holds the shared nav and refusal wording (#3792)
  [orgSlug]/payroll/rates/page.tsx, tables/page.tsx, export-settings/page.tsx ← read only (#3792): basic pay and item rates (`GET /hr/payroll/basic-pay`, `/rates`, `/items`), tax, social insurance and deduction tables with enrolments (`/statutory-tables`, `/employee-deductions`, `/profiles` for names), bank columns and GL codes (`/export-settings`). One loader file `lib/hr-payroll-config.ts`; each read is separate, so one refusal leaves the other sections. FastAPI decides (amounts or rates permission; export for settings): 403/404 = no access, a 403 `step_up_required` shows a code form (`components/pay-step-up-form.tsx`, Server Action `payroll/step-up-action.ts` posts `/auth/sessions/me/step-up`, then returns to the screen; fixed `?step_up=` notices, works with scripts off, #3934; "Use your passkey" (#4185) starts `passkey-step-up-actions.ts` (request id in a `__Host-` cookie, then the auth site) and `components/passkey-step-up-return.tsx` on `/` redeems it once and returns to the screen), both unreported; anything else is an alert reported by id only (`hr-payroll-*`), never an empty list. No amounts are logged. Changes and confirming stay in the portal
  [orgSlug]/forms/status/page.tsx ← daily status report (#3792 slice 4c): a plain GET form for day and shift (`?date=&shift=`, M/E/N, checked before any read), then the person's own department (`/hr/me/employment`) and the planned roster (`GET /hr/status-reports/staffing`, `lib/hr-daily-status.ts`) as a status pick per person, yes/no answers with their explanations and a saved-signature consent. `forms/status/actions.ts` re-reads the slug, employment and roster, takes statuses only for people the roster returned, and `POST /hr/status-reports` (`as_draft` false, no co-approvers). The API decides who may report and that everyone is confirmed (its message is shown); an unreadable roster is an alert reported by id only. Drafts, PDF preview and approval stay in the portal
  [orgSlug]/training/page.tsx ← training records (#3793): people in the caller's training scope (`GET /hr/training-employees`, `?search=&page=`), one person's history (`?person=`, `GET /hr/training-records`, `?archived=1`) and an Add form (`POST /hr/training-records`, shown only when the person's `can_create`; `training/actions.ts`). The API decides scope; archiving stays in the portal. Terminal is still in the portal
  [orgSlug]/training/matrix/page.tsx, training/requirements/page.tsx, me/training/page.tsx ← required training (#1890): the matrix (`GET /hr/training-matrix`, `?search=&department=&action=1&page=`; a table from `md`, a list per person below it), what each department needs (`GET/POST/DELETE /hr/training-requirements`, `requirements/actions.ts`) and the person's own row (`own_only`) with their history. Status words and tones: `lib/training-status.ts`
  [orgSlug]/training/lessons/page.tsx, training/lessons/setup/page.tsx ← lessons and paths (#1890): who came how far, furthest behind first (`GET /hr/training-progress`, `?department=&behind=1&page=`), recording and withdrawing a level (`POST /hr/training-levels`, `…/{entry_id}/withdraw`; the choices come from each cell's `may_give`), and the course of one department (`GET /hr/training-course`, `POST/PUT/DELETE /hr/training-lessons` and `/hr/training-paths`, shown on `can_set`/`can_remove`). `me/training` shows the person's own lessons (`own_only`). The setup page also loads a course file (`POST /hr/training-course/load`, `components/course-file-form.tsx`). Loads and saves: `lib/hr-lessons.ts`; lesson forms use `AccountForm` and lesson actions check the page account with `requirePageSession`; `lib/use-kept-form.ts` keeps what was typed when saving fails; level words: `lib/lesson-level.ts`
  [orgSlug]/training/lessons/record/page.tsx ← one person's lesson record to print (`GET /hr/training-lesson-record`, `?person=`; left out, one's own), `components/lesson-record.tsx`. `data-print-only` on a part of a page prints only that part (`globals.css`)
  [orgSlug]/training/lessons/[lessonId]/page.tsx ← one lesson to read (`GET /hr/training-lessons/{lesson_id}`), its recording link, its check questions (`POST …/answers`, `components/lesson-check.tsx`), and writing its text (`PUT …/text`) on `can_set`. `lib/lesson-text.ts` reads the marks for headings, lists, bold, italics and https addresses; `components/lesson-text.tsx` shows them as elements, so HTML in a text stays words
    Lesson, text and path forms send the full `updated_at` from the page and keep what the same account typed if a save fails. The text section opens again on a plain post. A recording form sends a new `submission_id` per form and gets another after saving. Course-file load is offered after a good check and sends `checked` with the same file and title choice. With scripts off, choose the same file again. When the file or title choice changes, check again.
    My training links to the department's other lessons from the existing progress read. The print link stays when the person has no active lesson cells. An empty or refused progress read says there are no current lessons to show. The quick check clears a question's mark and reason when its choice changes, and holds choices still while it marks. Long words wrap in lessons and in the print table.
  [orgSlug]/me/read-and-sign/page.tsx, read-and-sign/{page,new/page,[documentId]/page,[documentId]/confirmations/page}.tsx ← read and sign (#1890): the person's list (open, then confirm) and the follow-up for HR and managers (who has not, remind, new version, withdraw). The document page reads `GET /hr/read-sign-documents/{id}` and asks for the readers only when the counts are there (`hr.read_sign.read`). Each change of a document or a requirement first checks that its id belongs to the organisation in the path. `confirmations` is the proof per version, with people who moved or left. The three download routes (own document, own version, follow-up) share `lib/storage-link.ts`; the two of read and sign go back to their page with `?download=<reason>` when the file does not open. The download links do not prefetch. Opening the own version is recorded, so it is a form (`AccountForm`, POST) that names the account of its page; its address by itself (GET) leads to the list and opens nothing. Publishing sends multipart with the session token (`publishReadSign` in `lib/hr-read-sign.ts`); only `/<org>/read-and-sign/*` accepts a body above 2 MiB (`bodyLimitFor` in `lib/body-limit.ts`, file up to 8 MB)
  [orgSlug]/terminal/page.tsx ← terminal punches (#3793): department from `GET /hr/departments?organisation_id=` (`?department=`, a foreign id falls back to the first), punches the import could not place (`GET /hr/attendance/terminal-punches`, `?outcome=&offset=`, 50 a page), Decide again (`POST .../terminal-punches/reprocess`) and terminal users: link a device ID to a department member (`POST /hr/attendance/terminal-users`) and remove one (`DELETE`). `terminal/actions.ts` re-reads the slug and the organisation's departments, and takes the person and link ids only from that department's own members and links. FastAPI checks `roster.manage` per department: 403/404 = no access, unreported; anything else is an alert reported by id only (`hr-terminal-*`). Only device IDs and punch times are shown, never fingerprints. Uploading an export stays in the portal: `authApiFetch` sends JSON only, there is no multipart call from this app. No terminal credentials or pairing codes exist in the API
  [orgSlug]/me/parking/page.tsx ← own parking applications (`GET /hr/parking-permits`, no `department_id`, no organisation filter; `?page=`, 20 a page; read only #3793): status, vehicle insurance and decal expiry in words (`lib/parking-expiry.ts`, Grenada day). Applying, signing, issuing a decal and the department view stay in the portal
  [orgSlug]/me/clock/page.tsx ← clock in or out (#3793): `?site=<code>` from the QR/NFC link or a typed code; `me/clock/actions.ts` re-checks the slug, then `POST /hr/attendance/clock` (`lib/hr-clock.ts`) with a server-made idempotency key so a double submit cannot toggle arrival into departure. The API decides shift, department and approval (punch is pending until a supervisor approves); fixed refusal wording for 400/403/404/409, anything else reported by id only. Works with scripts off
  [orgSlug]/payroll/[periodId]/page.tsx ← one period, read only: status and quantities per pay item, no amounts, no actions (`GET /hr/payroll/periods/{id}`; a period of another organisation reads as not granted; 403/404 = no access)
  [orgSlug]/me/deductions/page.tsx ← own deductions and whether confirmed (`GET /hr/payroll/me/deductions`, no amounts so no two-step needed; 403 = not available); confirming stays in the portal
  [orgSlug]/forms/page.tsx, reports/page.tsx ← hubs linking to portal forms and to live registers (`src/lib/hr-screens.ts`)
  [orgSlug]/forms/shift-exchange/page.tsx ← shift exchange (#3792): the signed-in person asks a colleague of their own department to swap duties (`POST /hr/shift-swaps`, submitted, not a draft; `forms/shift-exchange/actions.ts`). Department from `GET /hr/me/employment` and the requester from the session; the colleague must be on the department's own member list (`GET /hr/departments/{id}/members`), all re-read in the action, never taken from the form. Signs with the saved signature (consent box). The colleague becomes a required approver (the API); no extra co-approvers, drafts or PDF preview here. Roster, rest-day and shift-membership rules are the API's (400/403/404/409 shown as its reason, unreported; anything else reported by id only, `hr-shift-exchange`). Works with scripts off
  [orgSlug]/forms/absentee/page.tsx ← absentee report (#3792 slice 4): the signed-in person files their own (`POST /hr/absentee-reports`, submitted, not a draft; `forms/absentee/actions.ts`). Department from `GET /hr/me/employment` and the person from the session, re-read in the action, never from the form; signs with the saved signature (consent box, `GET /hr/signature/me`). Notes-required reasons, department membership and filing rights are the API's (400/403/404/409 shown as its reason, unreported; anything else reported by id only, `hr-absentee-report`). Works with scripts off. Co-approvers, replacement person, drafts, PDF preview and the list of reports stay in the portal. Daily status forms are still a portal link (`/hr/status-reports` exists in the API); Leave application links to `me/leave/new`
  [orgSlug]/setup/page.tsx ← HR setup (#3791): jobs in order (Structure, People, Calendar and rules, `lib/setup-sections.ts`) with live counts (departments `GET /hr/setup/departments`, grades, staff); a person without `hr.setup.manage` gets one sentence, a failed count is simply left out. All nine sections are native; no portal links
  [orgSlug]/setup/departments/page.tsx ← departments list and a one-field Add department Server Action (`POST /hr/departments`, organisation from the checked slug); the department code is made from the name and prefixed with the organisation slug (so codes stay unique across organisations, #3893); rename stays in the portal
  [orgSlug]/setup/grades/page.tsx, grades/[gradeId]/page.tsx ← grades by department with an add form and an edit page (#3791); `grades/actions.ts` re-reads the slug, then the organisation's departments (new grade) or grades (edit: department is the grade's own) and `PUT /hr/setup/grades/{id}` (random id for a new grade, `hr.setup.manage` by the API)
  [orgSlug]/setup/holidays/page.tsx (`?year=`), holidays/[holidayId]/page.tsx ← public holidays: `GET/POST/PUT /hr/rosters/public-holidays`. The calendar is the country's, shared by every organisation, not this one's: the slug is checked, then the API decides (`roster.view` to read, global `roster.holidays.manage` to write). The page says so. A year outside four digits 2000 to 2100 (blank, `0`) never reaches the API (`lib/route-param.ts`)
  [orgSlug]/setup/shifts/page.tsx, shifts/[code]/page.tsx ← shift types (`GET /hr/rosters/shifts?include_inactive=true`, `POST`, `PATCH /{code}`; `roster.manage` or `roster.shift_types.manage` to read, the second held globally to write); the catalogue is shared by every organisation, and the page says so; a retired type keeps its past rosters. Forms: `lib/setup-form-parse.ts`, write outcomes: `lib/hr-setup-write.ts`. Route params go through `decodeParam` (a malformed `%` is a 404)
  [orgSlug]/setup/roster-rules/page.tsx, roster-rules/[departmentId]/page.tsx ← roster rules: organisation default (`GET/PUT /hr/rosters/organisations/{id}/rule-set`) and one department's own (`GET/PUT/DELETE /hr/rosters/departments/{id}/rule-set`, DELETE returns the department to the organisation's rules); `roster-rules/actions.ts` re-reads the slug, then the organisation's departments, so a foreign department id is refused; fields in `lib/roster-rule-fields.ts`; blank optional limits switch a rule off. `roster-rules/[departmentId]/union/page.tsx` (#3905): union coverage and worker type per person (`GET /hr/rosters/departments/{id}/rule-profiles`, `PUT /hr/rosters/employees/{id}/rule-profile`, `roster.rules.manage`); `union/actions.ts` re-reads the slug, then the organisation's departments, then that department's own people (a foreign department or person is refused); one form per person, fixed wording, works with scripts off. Union membership is sensitive: shown only when the API allows the read, never logged, and `lib/hr-setup-union-coverage.ts` reports only the area and HTTP status to Sentry, never the caught error. "Saved despite warnings" stays in the portal (Advanced)
  [orgSlug]/setup/notifications/page.tsx, notifications/[eventKey]/page.tsx ← notification settings (`GET /notifications/settings?organisation_id=`, `PUT /notifications/settings/{event_key}`, `notifications.manage`); the action re-reads the slug and the organisation's events (a foreign key is refused) and accepts only the timing settings that event already has. `notifications/snoozes/page.tsx` (#3905): active snoozes (`GET /notifications/snoozes?organisation_id=`), a Snooze form (`POST`) and End snooze (`DELETE /{id}`), `notifications/snoozes/actions.ts` re-reads the slug and the organisation's own events or snoozes (a foreign key or id is refused); the end time is worked out on the server from a fixed list of lengths (`lib/snooze-durations.ts`); fixed error wording, works with scripts off
  [orgSlug]/setup/policies/page.tsx ← approval policies (#3905): `GET /hr/setup/policies?organisation_id=`, named by department (`GET /hr/setup/departments`) and request kind (`lib/approval-policy-labels.ts`), never by raw key; `PUT /hr/setup/policies/{key}` with both flags (`hr.setup.manage`). Making a policy weaker (self-approval on, distinct approvers off) also needs `hr.approval_policy.weaken` and a fresh step-up, both the API's call: its sentence is shown for the missing key, a 403 `step_up_required` asks for the authenticator code, and a code typed in the form is checked first on the session (`confirmStepUp`) and never kept. `policies/actions.ts` re-reads the slug and the organisation's policies (a foreign key is refused). Works with scripts off
  [orgSlug]/setup/baseline/page.tsx, baseline/[userId]/page.tsx ← staff baseline: service and probation dates, employee number, employment type (`PUT /hr/setup/staff/{user_id}`) and an audited leave balance (`POST /hr/setup/staff/{user_id}/balance`). The person is found in the organisation's own staff list; department, grade, supervisor and mailbox come from that record, never the form. `setup/balance-import/page.tsx` imports opening balances from a CSV file or pasted rows (`POST /hr/setup/staff/balances/import`, `hr.setup.manage`): the file is read on the server and sent as text in a JSON body, the organisation comes from the checked slug, a check runs first and nothing is posted until Post balances is pressed
  [orgSlug]/advanced/page.tsx ← advanced settings (including the setup tools not built here), each linking to its portal screen (GAA_ADMIN_APP_URL; slice 8)
  signin/page.tsx          ← server redirect to `/auth/start`; only `sign_in=expired` renders a page
  auth/start|callback|logout
  api/health/route.ts
  runtime-env.js/route.ts  ← public settings for the browser
  error.tsx, global-error.tsx, not-found.tsx
```

Top-level folders must stay in the reserved-names list (`docs/ports.md`,
`apps/api/fastapi/src/utils/reserved_names.py`). `tests/test_reserved_names.py`
checks this for `hr`. Organisation slugs are dynamic, so they never become
folders here.

## Not built yet

- Add staff has no role choice: the role list route is superuser-only. It needs an org-zone roles read with its own key.
- The HR screens (roster, approvals, timesheet entry, document upload, setup) move here
  from gaa-admin in later slices.
- Deployment: no Dockerfile, release-scope entry, Compose service, Traefik route
  or Cloudflare origin rule. These are owner-merge deploy changes.
- Root `dev:web:hr` script (root `package.json` is owner-merge). Use
  `pnpm --filter @barrelsgd/web-hr dev`.

## Commands

```bash
pnpm --filter @barrelsgd/web-hr test        # vitest, jsdom, MSW
pnpm --filter @barrelsgd/web-hr type-check
node scripts/ci/check-ports.mjs             # 3016 must agree in every file
```

Dev server: `pnpm --filter @barrelsgd/web-hr dev` (host only).

- Theme: light only. The `[orgSlug]` layout pins `HR_DEFAULTS` (`src/lib/hr-theme-defaults.ts`) (`theme_mode: "light"`) in the boot script and the preferences provider. The picker, sign-in and error pages outside it are unchanged and have no theme provider (light).
