# Station 78958: moving the observers onto eRegister (cutover plan)

**Status:** Plan, not yet run. What it says about the cutover is an earlier draft (runbook, section 5)
**Owner:** GMS (operational content); maintained by Barrels Grenada
**Last updated:** 2026-12-31
**Issue:** #3041 (context #3027)

The hourly observations of station 78958 (MBIA, manual, 24 hours a day) have two records
today: the **paper register**, and the **Excel sheet** (the eRegister in Excel, a workbook per
month, also called the CL1 sheet). The **present routes** of the hourly SYNOP to WMO are the email
through EDIS (the **EDIS email**) and the present WIS2 route.
The new **eRegister** in GMS Admin becomes the third record. The owner has decided (14, 15 and 16 Dec
2026; the start was moved from 4 to 1 January on 24 Dec):

- The observers run eRegister **beside what they do today from Friday 1 January 2027, 00 UTC**
  (20:00 on Thursday 31 December 2026 in Grenada), and what they do today is kept as the fallback.
- If the run is clean **to Sunday 17 January** (17 days, so at least two weeks), eRegister takes over, by the plan for
  the change named below; the decision is taken on Monday 18 January.
- From the change on, eRegister is the source of truth that publishes 78958 to WIS2. SURFACE does
  not publish under this identifier (#619, #2221, ADR-0032).

How the three records work together (Barrels project lead, 22 Dec 2026):

- During the run the paper register, the Excel sheet and the present routes carry on exactly as today.
  eRegister is the only addition and must send nothing to WMO (#4228). The public weather pages show its
  approved hours.
- A correction in eRegister does not reach WMO during the run: whoever sent a wrong report sends the
  corrected one, the way they do today, and if they are off duty the GMS lead has it sent (runbook,
  top of the page).
- eRegister is compared with the Excel sheet for every UTC day, when the sheet for that day is
  complete, because that one can be saved as a file. The paper register settles any difference.
- The change from the present routes to eRegister gets a plan of its own, agreed with everybody it
  concerns before anything changes, on 18 January at the earliest. What this page and the runbook say
  about the cutover is not that plan but an earlier draft, and nobody follows it.
- The owner and the GMS lead decide together when a present record or route stops. The GMS lead gives
  the word in writing, it is confirmed by a call, and it is logged. Until then every one of them
  goes on.

This page is the plan; the day-by-day checks, pass and fail criteria, the sending switch,
rollback and communications are in `eregister-78958-parallel-run-runbook.md`. Code facts are in `docs/api/eregister-reference.md` (invariants in `apps/api/fastapi/src/eregister/AGENTS.md`);
the WMO rules are in `docs/operations/eregister-wmo-conformance.md`. It names no
person and no contact: roles only, because this repository is public.

## 1. Prerequisites (on production by Wednesday 30 December 2026)

Production releases need the owner's one approval per window (two a day), so the last release that can
carry a fix is the one that is live before 20:00 in Grenada on Wednesday 30 December. Rehearse on staging first
(item 1.1). Tick each box on the day it was checked; the evidence is kept privately.

### 1.1 Rehearsal and build

- [ ] Dress rehearsal on staging by Wednesday 30 December, with sending off: a full UTC day
      of test hours is entered and approved, and daily checks 1 to 3 and the export of
      check 5 of the runbook are done on it. This proves recording and the refusals only,
      never a real send. Never rehearse on production.
- [ ] The comparison of check 5 is proven with one real past day of the Excel sheet, on a
      local register: made-up staging hours have no Excel sheet to compare with. By the platform
      runtime, before 30 December; the GMS lead hands over the sheet privately, and every copy of
      it is deleted after the test, also the hours loaded into the local test register.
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
on (18 January at the earliest). They must all be done before that. **This list is an earlier draft
(runbook, section 5). Do not start on it before the plan for the change is agreed:** a test file
could go out as a real report.

- [ ] These five settings are set for production (`docs/env.md`), and a test file reaches
      wis2box. No other `WIS2BOX_` setting needs a value:
      - variables `WIS2BOX_S3_ENDPOINT_URL`, `WIS2BOX_S3_BUCKET` and
        `WIS2BOX_TOPIC_HIERARCHY`;
      - secrets `WIS2BOX_S3_ACCESS_KEY_ID` and `WIS2BOX_S3_SECRET_ACCESS_KEY`.

      The station settings keep their defaults (`WIS2BOX_WIGOS_ID` is `0-20000-0-78958`).
      The wis2box that receives production files must be up (#4083).
- [ ] `WIS2BOX_CAP_TOPIC_HIERARCHY` must be unset. It is not for observations: it is the
      switch for handing CAP warnings to wis2box, which uses the same storage settings.
- [ ] The secret `EREGISTER_OBS_RECIPIENTS` is set (otherwise "Email observation" answers
      409), never the variable of that name, whose value a deploy log shows, and
      `EREGISTER_SEND_REQUIRE_ACCEPTED` must be `true`.
- [ ] The worker is running `send_wis2_publications` (every 30 s), and the
      freshness feed `wis2box_publications` (15 minute window) reports in the staff
      freshness report.
- [ ] Daily send monitoring is configured: `docs/operations/launch-monitoring-inputs.md`
      covers `eregister-sends` and `wis2-sends` (#645). It is in place before sending goes on.
- [ ] The look within the hour is on (#4756): the worker job `check_network_seen` reads WMO's public
      network every ten minutes, nights and weekends included, and tells the observer on duty which
      hour or correction of eRegister was not seen there. Its flag `eregister-network-seen-alerts` is
      created disabled, and goes on together with sending. Before that: the wis2box that publishes uses
      our own mapping (with the official one every correction is told as not seen), and one real file has been
      seen by the check.
- [ ] The `grenmet_monitor` read of `eregister_send.refused_by_policy` works (#3030);
      the daily audit says so on stderr if it does not.

### 1.3 People and access

- [ ] Accounts and roles as in section 2 are granted and each observer has signed in
      once on a work device.
- [ ] Observer guide (`eregister-observer-quick-guide.md`, #4226) handed out and the hands-on session held. The owner agrees
      the date with GMS; the session is before the first hour on Thursday 31 December.

### 1.4 Alerts and checks

- [ ] The owner records by 30 December whether to enable missing-hour alerts during the
      parallel run or at cutover. Leave `eregister-observation-alerts` off through the
      last sweep for the hour before the run (section 4.3).
- [ ] The missing-hours page (`/wxproducts/hourly/missing`) answers for 78958 for a past
      day, for the person who will read it each day: it needs
      `eregister.missing_hours.read`, which only `gms-lead` holds.
- [ ] The QC limits for the elements are decided and set, or the owner accepts a run without
      them:
      `PUT /api/v1/eregister/org/qc-limits/{element}`.
- [x] What is transmitted during the run: nothing, hours are recorded only (#4228).

## 2. Observer accounts and roles

Roles are the existing ones in `src/auth/permissions.py`; grant them from GMS Admin
(Users, Manage roles and access; `docs/operations/staff-onboarding.md`). An observer
needs a Barrels account first; no guest or shared logins (owner rule: every product
needs an account, and every entry is audited to a person).

| Who                                      | Role                 | What it allows                                                                                                            |
| ---------------------------------------- | -------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Each observer                            | `eregister-observer` | Create, validate, accept, reject, reopen and correct their own entries. Review another observer's entry one at a time. |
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

## 3. The parallel run (1 to 17 January 2027, UTC)

Every hour of 78958 (00 to 23 UTC) is recorded in the paper register and the Excel sheet, as
today, and also in eRegister, by the observer on duty. The first is 00 UTC on Friday 1 January, which is
20:00 on Thursday 31 December in Grenada.

1. Observer enters the hour in wxRegister (gaa-admin, `/wxproducts/hourly`, on the
   sidebar) with the coded groups as on the paper register
   (`POST /api/v1/eregister/observations`; `POST .../validate-synop` runs the same
   rules). Errors block the save; warnings are advice.
2. "Save and approve" accepts in the same step (`.../accept`); a wrong accepted entry
   is fixed with `.../correct`, never overwritten (a `COR`/CCx label is added to the
   report, and the WIS2 file carries the correction number).
3. Sending is off for the run (#4228): before the first hour, a holder of
   `eregister.stations.sending` (`eregister-qc`) sets `PUT /stations/78958/sending`
   with `{"enabled": false}`, so approving records the hour without queuing WIS2 or
   email (no duplicate reports to WMO while the present routes still send). The same call
   with `{"enabled": true, "send_from": "<first hour, UTC>"}` turns sending on: nobody makes it
   before the plan for the change says so. Earlier hours stay recorded only. With it off, hand sends (`.../publish`, `.../email`) are refused too (409, audited as
   `eregister_send_refused`): 78958 is record only until it is turned on. With it
   on, `.../accept` queues WIS2 (once per hour, by the publish gate) and email for
   every role, observers included.
4. Daily, the reviewer reads the day: `GET /observations`, `POST
   /observations/review-day` and `GET /eregister/wmo-deliveries` (every hour "sending off",
   nothing sent). A GMS lead reads `GET /org/missing-hours` (every hour accepted), because
   only that role holds its key. Who does which check: runbook, sections 1 and 3.
5. Comparison of each hour with the Excel sheet, one UTC day at a time when the sheet for that
   day is complete, and all 17 days before the decision on 18 January. The paper register
   settles any difference.
   1 January needs two workbooks, December and January (comparison page, "Steps").
   Follow `eregister-parallel-run-comparison.md` (`scripts/compare_parallel_run.py`,
   #4227): it compares the Excel sheet with `GET /eregister/export` and lists every
   difference as a line with hour, element, both values and the reason.
6. The automatic checks run without the observer: the AWC cross-check against the
   TGPY METAR (`GET /eregister/awc-crosscheck`, worker `crosscheck_awc_metars` at :07
   and :37) and the QC flags (`GET /eregister/org/qc-flags`). Both are advisory; reading
   the cross-check is optional, not a daily check.
7. On 11 and 18 January the lead reads `GET /eregister/org/qms-metrics` (archive completeness)
   and `GET /eregister/org/missing-hours`. Use `start=2027-01-01` with `end=2027-01-10` for the
   first reading and `end=2027-01-17` for the final one. Both dates are inclusive UTC dates.
   Include `station_id=78958` for `missing-hours`.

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

The GMS lead also asks the EDIS sender once a day whether every email report went out (runbook,
check 7). That does not count for the go decision.

### 4.2 Go decision, Monday 18 January 2027

Go means that the run was good. It does not turn sending on: that waits for the plan for the change
(runbook, section 5). Go needs all of:

1. All 17 UTC days of the run (1 to 17 January) with section 4.1 true on every day, or each
   exception explained and fixed with no repeat. Complete the 17 January Grenada local review
   after 00:30 Grenada on 18 January, before making the decision.
2. `qms-metrics` archive completeness covers all 408 hours of the final 1 to 17 January UTC
   range. Judge SYNOP delivery timeliness after the change, by its own plan.
3. No unresolved difference against the Excel sheet that points to an eRegister fault
   (a data-entry difference is training, not a fault).
4. No unreviewed `failed` send and no open incident for eRegister (`incident-runbook.md`).
5. Observers and the reviewers say they are ready; the GMS lead agrees.
6. Every 78958 hour was recorded in eRegister for 7 days, the flag's success metric.
   Use the daily missing-hours log as the evidence if the flag stayed off.

No-go: extend the run another week (decide again the following Monday) or stop
(section 6). The paper register, the Excel sheet and the present routes go on in both cases.

### 4.3 The missing-hour alert

`eregister-observation-alerts` gates the hourly "Observation missing" sweep
(`src/eregister/gms_sweeps.py`, run by `run_gms_notification_sweeps` every five minutes).
Create it through `POST /api/v1/feature-flags/admin`: audience `everyone: true`,
environments empty or including production, and a non-blank success metric (outside
local the API refuses to enable a flag without one). An organisation, user or
percentage audience leaves the alert silently off, because the sweep evaluates the
flag with no subject. The owner may create it disabled in advance.

Keep it disabled through the 00:10 UTC sweep on 1 January (20:10 Grenada on
31 December). That sweep still checks the 23:00 UTC observation on 31 December,
before the run. The 00:00 UTC trial observation first becomes eligible at 00:15 UTC
(20:15 Grenada). If the owner chooses alerts during the run, enable the flag at or
after 00:15 UTC and verify the next sweep. Enable or disable it with `PATCH .../{flag_id}`.

### 4.4 The look at WMO's network

While sending is off, `eregister-station-watch-alerts` gates another look of the same job
(`src/eregister/station_watch.py`): was a report of 78958 from **any** sender seen on WMO's network
45 minutes after each hour? It watches the present routes, says nothing about who sent a report, and
does not count for the go decision. It is optional during the run and stays off until the owner
creates it, in the same way as the flag of section 4.3. When sending goes on it watches only the
hours before the station's first hour to send (`send_from`), and
`eregister-network-seen-alerts` (section 1.2) has to be on for the hours from then.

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
| Public               | `GET /eregister/public/current`, `/public/month-summary` (a rejected row is never shown)              |

## 6. Rollback

The paper register, the Excel sheet and the present routes never stop during the run, so rollback is a
decision, not a repair.

1. **During the run:** they stay the record and the sender; stop entering in eRegister (or
   continue record-only). Nothing to undo elsewhere.
2. **Stop publishing from eRegister:** turn the sending switch off (runbook, section 6). If
   it is found on during the run, a switch holder does this at once.
   Approvals then queue nothing, waiting files and emails are cancelled and hand sends are
   refused; no role needs to change. A WIS2 file already sent cannot be unsent, and a
   correction made while sending is off is recorded only. If eRegister sent wrong values, the GMS
   lead has the corrected report sent by the present routes (runbook, section 7).
3. **Silence the alert:** disable the flag `eregister-observation-alerts`.
4. **Wrong data kept in the register:** reject a draft (`.../reject`, reason 3+
   characters); rejected rows are never public or sent. Correct an approved hour
   (`.../correct`): reject is refused for it. Do not delete. Imported or
   archive data is `historical` and is unaffected.
5. **After the cutover** (after 18 January; earlier draft, see the runbook, section 5): the same
   steps, plus the old route reports every hour that was not sent (runbook, section 7, step 2), and
   the GMS lead names the date the old method resumes and the gap hours are entered later from the
   paper record through `POST /eregister/observations` (or the CL1 import,
   `docs/operations/eregister-csv-import.md`, which saves drafts only on a local
   machine and needs the owner's go for anything else).
6. Record the reason privately and fix before trying again. The issue (#3041) is public: it gets the
   decision, not the reason.

## 7. Sign-off

Roles only. Each signs in the issue as a comment, or the owner records it on their behalf.

| Step                              | Signs                                                                |
| --------------------------------- | -------------------------------------------------------------------- |
| Prerequisites ticked (section 1)  | Barrels platform runtime, then the owner                             |
| Start of the run (1 January UTC)  | GMS lead agrees; owner confirms the flag decision                    |
| Weekly review (11 and 18 January) | GMS lead and the duty or senior forecaster                           |
| Go (18 January): the run was good. Sending waits for the plan for the change | Owner, on the GMS lead's recommendation                              |
| When a present record or route stops | Owner and GMS lead decide together; the GMS lead gives the word in writing and confirms it by a call |
| Rollback                          | The GMS lead may call it at any time; the owner is told the same day |

## 8. Open items

| Item                                                                                                   | Issue |
| ------------------------------------------------------------------------------------------------------ | ----- |
| Hands-on session (guide written: `eregister-observer-quick-guide.md`)                                  | #4226 |
| Hour-by-hour comparison against the Excel sheet (built; runbook `eregister-parallel-run-comparison.md`) | #4227 |
| What is transmitted during the run                                                                     | #4228 |
| The plan for the change from the present routes to eRegister                                           | #3041 |
| Send monitoring, before sending goes on                                                                | #645  |
| Weather stack and wis2box                                                                              | #4083 |
| Owner's fine-tuning and missing-feature list (each its own issue linked to #3041)                      | #3041 |
