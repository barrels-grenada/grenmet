# Station 78958: moving the observers onto eRegister (cutover plan)

**Status:** Plan, not yet run
**Owner:** GMS (operational content); maintained by Barrels Grenada
**Last updated:** 2026-12-22
**Issue:** #3041 (context #3027)

The hourly observations of station 78958 (MBIA, manual, 24 hours a day) have two records
today: the **paper register**, and the **Excel sheet** (the eRegister in Excel, a workbook per
month, also called the CL1 sheet). The hourly SYNOP goes to WMO in two ways: by email through EDIS
(the **EDIS email**; confirmed by the owner on 22 Dec 2026), and on WIS2 from a server of the
Caribbean Meteorological Organization, under GMS's centre name `gd-metservice` (the **CMO report**;
seen from outside for every hour of 21 and 22 Dec 2026 that was looked up). The new **eRegister** in GMS Admin
becomes the third record. The owner has decided (14, 15 and 16 Dec 2026):

- The observers run eRegister **beside what they do today from Monday 4 January 2027, 00 UTC**
  (20:00 on Sunday 3 January in Grenada), and what they do today is kept as the fallback.
- If the run is clean for **two weeks** (to Sunday 17 January), eRegister takes over; the
  decision is taken on Monday 18 January.
- eRegister is the source of truth that publishes 78958 to WIS2, and SURFACE does not publish
  under this identifier (#619, #2221, ADR-0032).

How the three records work together (Barrels project lead, 22 Dec 2026):

- During the run the paper register, the Excel sheet, the EDIS email and the CMO report carry on
  exactly as today. eRegister is the only addition and sends nothing (#4228).
- eRegister is compared with the Excel sheet for every UTC day, when the sheet for that day is
  complete, because that one can be saved as a file. The paper register settles any difference.
- When eRegister starts to send, the EDIS email of the SYNOP goes on. It stops only when the GMS
  lead says "Stop the email from hour X", after the reports have been seen from outside our own systems and WMO has agreed
  (runbook, section 5). Until then each hour goes by email and on WIS2, as it does today.
- The CMO report is the fourth way an hour travels today, beside the paper register, the Excel sheet
  and the EDIS email. The run changes nothing there: eRegister sends nothing, so there is no double.
- The CMO report stops at the hour at which eRegister starts to send, agreed with CMO in advance: two
  senders with the same name on WIS2 would hide each other.
- What stops, stops in this order: the CMO report, the EDIS email, the Excel sheet, the paper
  register. The EDIS
  message may be made from the Excel sheet, so the sheet never stops before the email.

This page is the plan; the day-by-day checks, pass and fail criteria, the sending switch,
rollback and communications are in `eregister-78958-parallel-run-runbook.md`. Code facts are in `docs/api/eregister-reference.md` (invariants in `apps/api/fastapi/src/eregister/AGENTS.md`);
the WMO rules are in `docs/operations/eregister-wmo-conformance.md`. It names no
person and no contact: roles only, because this repository is public.

## 1. Prerequisites (on production by Saturday 2 January 2027)

Production releases need the owner's one approval per window (two a day), so the last release that can
carry a fix is the one approved on Friday 1 January. Rehearse on staging first
(item 1.1). Tick each box with evidence from the day it was checked.

### 1.1 Rehearsal and build

- [ ] Dress rehearsal on staging by Wednesday 30 December, with sending off: a full UTC day
      of test hours is entered and approved, and daily checks 1 to 3 and the export of
      check 5 of the runbook are done on it. Staging has no wis2box storage and no
      recipients, on purpose, so this proves recording and the refusals only. Never rehearse
      on production.
- [ ] The comparison of check 5 is proven with one real past day of the Excel sheet, on a
      local register: made-up staging hours have no Excel sheet to compare with. By the platform
      runtime, before 30 December; the GMS lead hands over the sheet privately.
- [ ] Production runs a build that includes everything in section 5 (the routes below
      are the ones on `dev` today; check `docs/api/routes.md`).
- [ ] The register database exists in production with its own Alembic head applied
      (`eregister` chain; station 78958 seeded as manual, 24 hours, `aerodrome_icao`
      TGPY, migrations `eregister_0006` and `eregister_0010`). Check with
      `GET /api/v1/eregister/stations/78958`: `source_kind` manual, `active` true, 24 hours.
- [ ] Station pressure amounts for 78958 are set (`GET` and `PUT
      /api/v1/eregister/stations/78958/settings`; owner constants: QFE +0.3, sea level
      +1.0, QNH +0.1 hPa, see the AGENTS.md MetPy section) so the derived groups
      are right from the first hour.

### 1.2 Sending (WIS2 and email): before cutover, not before the run

With sending off, approving an hour attempts no send, so these can wait until sending goes
on (18 January at the earliest). They must all be done before that.

- [ ] These five settings are set or confirmed for production (`docs/env.md`). No other `WIS2BOX_`
      setting needs a value:
      - variables `WIS2BOX_S3_ENDPOINT_URL`, `WIS2BOX_S3_BUCKET` and
        `WIS2BOX_TOPIC_HIERARCHY` (the last two have a default in the code: confirm them);
      - secrets `WIS2BOX_S3_ACCESS_KEY_ID` and `WIS2BOX_S3_SECRET_ACCESS_KEY`.

      The station settings keep their defaults (`WIS2BOX_WIGOS_ID` is `0-20000-0-78958`).
      The wis2box that receives production files must be up: the weather stack move is
      tracked in #4083 (open).
- [ ] It is settled with CMO which wis2box publishes as `gd-metservice` from the first hour that
      eRegister sends, and who stops the CMO report at that hour (runbook, section 5, step 1).
- [ ] The address is that wis2box, not a local one, confirmed by the wis2box operator, and the storage is reached with a file that is not published (runbook,
      section 5, step 2). Never test with a file under the live topic.
- [ ] A report can be seen from outside our own systems (runbook, section 5, "See a report from
      outside").
- [ ] `WIS2BOX_CAP_TOPIC_HIERARCHY` stays unset. It is not for observations: it is the
      switch for handing CAP warnings to wis2box, which uses the same storage settings.
- [ ] `EREGISTER_OBS_RECIPIENTS` is set (otherwise "Email observation" answers 409), never with the
      EDIS address in it, and `EREGISTER_SEND_REQUIRE_ACCEPTED` stays `true`.
- [ ] The worker is running `send_wis2_publications` (every 30 s), and the
      freshness feed `wis2box_publications` (15 minute window) reports in the staff
      freshness report.
- [ ] Daily send monitoring is configured: `docs/operations/launch-monitoring-inputs.md`
      covers `eregister-sends` and `wis2-sends`; the production setup is still open
      (#645). Without it a stuck send is not reported.
- [ ] The `grenmet_monitor` read of `eregister_send.refused_by_policy` works (#3030);
      the daily audit says so on stderr if it does not.

### 1.3 People and access

- [ ] Accounts and roles as in section 2 are granted and each observer has signed in
      once on a work device.
- [ ] Observer guide (`eregister-observer-quick-guide.md`, #4226) handed out and the hands-on session held. The owner agrees
      the date with GMS; the session is before Monday 4 January.

### 1.4 Alerts and checks

- [ ] Feature flag `eregister-observation-alerts` created and enabled (section 4.3).
      The owner decides whether it goes on at the start of the run (recommended, so a
      missed hour is seen on day one) or at the cutover.
- [ ] The missing-hours page (`/wxproducts/hourly/missing`) answers for 78958 for a past
      day, for the person who will read it each day: it needs
      `eregister.missing_hours.read`, which only `gms-lead` holds.
- [ ] The QC limits for the elements are decided and set, or the owner accepts that the
      automatic value checks stay off (nothing is seeded):
      `PUT /api/v1/eregister/org/qc-limits/{element}`.
- [x] What is transmitted during the run: nothing, hours are recorded only (#4228).

## 2. Observer accounts and roles

Roles are the existing ones in `src/auth/permissions.py`; grant them from GMS Admin
(Users, Manage roles and access; `docs/operations/staff-onboarding.md`). An observer
needs a Barrels account first; no guest or shared logins (owner rule: every product
needs an account, and every entry is audited to a person).

| Who                                      | Role                 | What it allows                                                                                                            |
| ---------------------------------------- | -------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Each observer                            | `eregister-observer` | Create entries, validate, accept, reject, reopen, review and correct their own entries; cannot send or review a whole day |
| Sender (any observer who also hands off) | `eregister-sender`   | Adds email and WIS2 publish (`eregister.observations.email`, `.publish`)                                                  |
| Duty or senior forecaster                | `eregister-qc`       | Everything above plus the BUFR override, station management and review of a whole day (`eregister.days.review`)           |
| GMS lead                                 | `gms-lead`           | Reads missing hours and can recover one (queues its WIS2 file), QMS metrics, QC limits and sets them, and the export      |

Rules the plan relies on:

- One named account per observer; no shared account. The accepting observer is not
  the reviewer: review is optional and by someone else, and never blocks sending.
- At least two people hold `eregister-qc` so a day is never without a reviewer or a
  BUFR override.
- Only the owner (or a superuser acting on the owner's word) creates the feature
  flag; flag admin routes need `feature_flags.flags.read` and `.write`.
- Remove the role from anyone who leaves the roster the same day; the audit trail
  (`audit` entity `eregister_observation`) keeps what they did.

## 3. The parallel run (4 to 17 January 2027)

Every hour of 78958 (00 to 23 UTC) is recorded in the paper register and the Excel sheet, as
today, and also in eRegister, by the observer on duty. The first is 00 UTC on 4 January, which is 20:00 on
Sunday 3 January in Grenada.

1. Observer enters the hour in wxRegister (gaa-admin, `/wxproducts/hourly`, on the
   sidebar) with the coded groups as on the paper register
   (`POST /api/v1/eregister/observations`; `POST .../validate-synop` runs the same
   rules). Errors block the save; warnings are advice.
2. "Save and approve" accepts in the same step (`.../accept`); a wrong accepted entry
   is fixed with `.../correct`, never overwritten (a `COR`/CCx label is added to the
   report, and the WIS2 file carries the correction number).
3. Sending is off for the run, on at cutover (#4228): before the first hour, a holder of
   `eregister.stations.sending` (`eregister-qc`) sets `PUT /stations/78958/sending`
   with `{"enabled": false}`, so approving records the hour without queuing WIS2 or
   email (no duplicate reports to WMO while the EDIS email still goes). At cutover
   the same call with `{"enabled": true}` turns sending on. The default is on; with it
   off, hand sends (`.../publish`, `.../email`) are refused too (409, audited as
   `eregister_send_refused`): 78958 is record only until it is turned on. With it
   on, `.../accept` queues WIS2 (once per hour, by the publish gate) and email for
   every role, observers included.
4. Daily, the reviewer reads the day: `GET /observations`, `POST
   /observations/review-day` and `GET /eregister/wmo-deliveries` (every hour "sending off",
   nothing sent). A GMS lead reads `GET /org/missing-hours` (every hour accepted), because
   only that role holds its key. Who does which check: runbook, sections 1 and 3.
5. Comparison of each hour with the Excel sheet, one UTC day at a time when the sheet for that
   day is complete, and all 14 days before 18 January; the paper register settles any difference. Follow
   `eregister-parallel-run-comparison.md` (`scripts/compare_parallel_run.py`,
   #4227): it compares the Excel sheet with `GET /eregister/export` and lists every
   difference as a line with hour, element, both values and the reason.
6. The automatic checks run without the observer: the AWC cross-check against the
   TGPY METAR (`GET /eregister/awc-crosscheck`, worker `crosscheck_awc_metars` at :07
   and :37) and the QC flags (`GET /eregister/org/qc-flags`). Both are advisory; reading
   the cross-check is optional, not a daily check.
7. Weekly (Mon 11 and Mon 18 January) the lead reads
   `GET /eregister/org/qms-metrics` (archive completeness only: SYNOP on time reads 0%
   while sending is off) and `GET /eregister/org/missing-hours`.

## 4. Go / no-go

### 4.1 Daily during the run (the reviewer and a GMS lead)

All true, else log the reason:

- Every hour of the UTC day has an accepted SYNOP (`missing-hours`: every hour `recorded`
  with `observation_state: accepted`; "none missing" is not enough, because a draft also
  counts as recorded).
- Nothing was sent: `wmo-deliveries` shows every hour as `sending_off`, and no hour has a
  send in any state (`GET .../sends`).
- Every difference against the Excel sheet has an explanation. This one may be logged later, when
  the sheet for the day is complete.

### 4.2 Go decision, Monday 18 January 2027

Go (eRegister takes over) needs all of:

1. Two consecutive weeks with section 4.1 true on every day, or each exception
   explained and fixed with no repeat.
2. `qms-metrics` archive completeness is 100% in both weeks. SYNOP on time is not a
   criterion: it counts only what eRegister sent, so it reads 0% while sending is off. It is
   judged in the first hours after cutover (runbook, section 5).
3. No unresolved difference against the Excel sheet that points to an eRegister fault
   (a data-entry difference is training, not a fault).
4. No unreviewed `failed` send and no open incident for eRegister (`incident-runbook.md`).
5. Observers and the reviewers say they are ready; the GMS lead agrees.
6. The success metric of the flag holds: every 78958 hour recorded in eRegister for 7 days.

No-go: extend the run another week (decide again the following Monday) or stop
(section 6). The paper register, the Excel sheet, the EDIS email and the CMO report go on in both cases.

### 4.3 The missing-hour alert

`eregister-observation-alerts` gates the hourly "Observation missing" sweep
(`src/eregister/gms_sweeps.py`, run by `run_notification_sweeps`). Create it through
`POST /api/v1/feature-flags/admin`: enabled, audience `everyone: true`,
environments empty or including production, and a non-blank success metric (outside
local the API refuses to enable a flag without one). An organisation, user or
percentage audience leaves the alert silently off, because the sweep evaluates the
flag with no subject. The worker picks it up within 30 seconds. Switch off with
`PATCH .../{flag_id}`.

## 5. Routes and jobs this plan uses (all on `dev`)

| Step                 | Route or job                                                                                              |
| -------------------- | --------------------------------------------------------------------------------------------------------- |
| Station and settings | `GET`/`PATCH /eregister/stations/78958`, `GET`/`PUT .../settings`                                         |
| Enter, validate      | `POST /eregister/observations`, `.../validate-synop`                                                      |
| QC                   | `.../{id}/accept`, `reject`, `reopen`, `correct`, `review`, `POST .../review-day`, `.../bufr-override`    |
| Send                 | `.../{id}/publish`, `.../{id}/email`, `GET .../{id}/sends`; job `send_wis2_publications`                  |
| Delivery view        | `GET /eregister/wmo-deliveries`, `GET /eregister/org/missing-hours`                                       |
| Quality              | `GET /eregister/org/qms-metrics`, `/org/qc-flags`, `/org/qc-limits`, `PUT /org/qc-limits/{element}`       |
| Cross-check          | `GET /eregister/awc-crosscheck`; job `crosscheck_awc_metars`                                              |
| Comparison           | `GET /eregister/export`, then `scripts/compare_parallel_run.py` (#4227)                                   |
| Alert                | flag `eregister-observation-alerts`; `/feature-flags/admin`                                               |
| Public               | `GET /eregister/public/current`, `/public/month-summary` (accepted rows only; provisional until accepted) |

## 6. Rollback

The paper register, the Excel sheet, the EDIS email and the CMO report never stop during the run, so rollback
is a decision, not a repair.

1. **During the run:** they stay the record and the sender; stop entering in eRegister (or
   continue record-only). Nothing to undo elsewhere.
2. **Stop publishing from eRegister:** turn the sending switch off (runbook, section 6). If
   it is found on during the run, a switch holder does this at once.
   Approvals then queue nothing, waiting files and emails are cancelled and hand sends are
   refused; no role needs to change. A WIS2 file already sent cannot be unsent, and a
   correction made while sending is off is recorded only: tell the GMS lead, who has it sent
   by EDIS email.
3. **Silence the alert:** disable the flag `eregister-observation-alerts`.
4. **Wrong data kept in the register:** reject a draft (`.../reject`, reason 3+
   characters); rejected rows are never public or sent. Correct an approved hour
   (`.../correct`): reject is refused for it. Do not delete. Imported or
   archive data is `historical` and is unaffected.
5. **After the cutover** (after 18 January): while the EDIS email still goes, sending is turned off
   and the CMO report starts again. Once it has stopped, it starts again with the first hour that was not approved yet when
   sending was read as off, and it reports every hour that was not sent or not seen from outside
   (runbook, section 7). The gap hours are entered later from the
   paper register through `POST /eregister/observations` (or the CL1 import,
   `docs/operations/eregister-csv-import.md`, which saves drafts only on a local
   machine and needs the owner's go for anything else).
6. Record the reason in the issue (#3041) and fix before trying again.

## 7. Sign-off

Roles only. Each signs in the issue as a comment, or the owner records it on their behalf.

| Step                              | Signs                                                                |
| --------------------------------- | -------------------------------------------------------------------- |
| Prerequisites ticked (section 1)  | Barrels platform runtime, then the owner                             |
| Start of the run (4 January UTC)  | GMS lead agrees; owner confirms the flag decision                    |
| Weekly review (11 and 18 January) | GMS lead and the duty or senior forecaster                           |
| Go to cutover (18 January)        | Owner, on the GMS lead's recommendation                              |
| Which wis2box eRegister uses, and when the CMO report stops | Owner with the GMS lead, agreed with CMO |
| When the EDIS email stops         | GMS lead, after WMO's answer and with the owner's agreement          |
| When the Excel sheet stops        | GMS lead, after the EDIS email has stopped                           |
| What happens to the paper register | Owner with the GMS lead                                             |
| Rollback                          | The GMS lead may call it at any time; the owner is told the same day |

## 8. Open items

| Item                                                                                                   | Issue |
| ------------------------------------------------------------------------------------------------------ | ----- |
| Hands-on session (guide written: `eregister-observer-quick-guide.md`)                                  | #4226 |
| Hour-by-hour comparison against the Excel sheet (built; runbook `eregister-parallel-run-comparison.md`) | #4227 |
| What is transmitted during the run                                                                     | #4228 |
| How the hour gets to the CMO server, which wis2box eRegister uses, the right station and barometer heights, WMO's answer on stopping the email, and the bulletin header (runbook, section 5, step 1) | #3041 |
| Production send monitoring configuration                                                               | #645  |
| Weather stack and wis2box on the home server                                                           | #4083 |
| Owner's fine-tuning and missing-feature list (each its own issue linked to #3041)                      | #3041 |
