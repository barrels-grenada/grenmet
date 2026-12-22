# Station 78958 parallel run and cutover: operating runbook

**Status:** Draft runbook for the run from Monday 4 January 2027, 00 UTC (Sunday 3 January, 20:00 in Grenada)
**Owner:** GMS (operational content); maintained by Barrels Grenada
**Last updated:** 2026-12-22
**Issue:** #3041 (decision on what is transmitted: #4228)

**When the run starts and ends.** The checks count UTC days, and Grenada is four hours behind
UTC, so the run starts on Sunday evening, not on Monday morning:

| | Grenada time | UTC |
| --- | --- | --- |
| First hour of the run | **20:00, Sunday 3 January 2027** | 00:00, Monday 4 January |
| Last hour of the run | 19:00, Sunday 17 January 2027 | 23:00, Sunday 17 January |

If recording in eRegister starts only on Monday morning, 4 January fails checks 2 and 5.

**The three records, and the two ways to WMO.** 78958 has three records during the run, and this
page always calls them by these names:

| Name here | What it is | During the run | After the go decision |
| --- | --- | --- | --- |
| **Paper register** | The manual register, filled in by hand | As today. It settles any difference between the other two | Stays longest, as the fallback |
| **Excel sheet** | The eRegister in Excel: the month's workbook with one row per hour (the CL1 sheet) | As today. eRegister is compared with it, day by day | Stops after the EDIS email, never before it, when the GMS lead says so |
| **eRegister** | The new one, in GMS Admin (`/wxproducts/hourly`) | The only addition. It records; it sends nothing. | Sends from the agreed hour on (section 5) |

The hourly SYNOP report of 78958 goes to WMO in **two ways today**, and both go on unchanged during
the run. eRegister sends nothing, so nothing goes out twice because of the run.

- The **EDIS email**, onto WMO's older network. It goes on for a time after eRegister has started to
  send, and stops only when the GMS lead says: **"Stop the email from hour X"** (section 5).
- The **CMO report**, on WIS2: a server of the Caribbean Meteorological Organization (CMO) publishes
  the hour under GMS's own centre name, `gd-metservice`. Seen from outside on 21 and 22 December
  2026: every one of 31 hours in a row, mostly within five minutes after the hour, and the 18:00 UTC
  report had the same pressure, temperatures and wind as the email. It does not come from eRegister.
  How the hour gets there is not known yet (section 5, step 1). It stops at the hour at which
  eRegister starts to send, because both would use the same name on WIS2.

**After the last hour, observers go on with all of it.** The GMS lead says when each thing stops, in
this order: the CMO report, the EDIS email, the Excel sheet, the paper register (section 5). The two
weeks are what is judged.

The sending switch (#4261) and its control in GMS Admin (#4319) are in release v1.28.0.

**So WMO keeps getting every hour while eRegister's sending is off,** and sending can be turned off
before the run (the EDIS email is confirmed by the owner, 22 December 2026). ADR-0032 is about
SURFACE and WIS2; it does not speak about the EDIS email or the CMO report.

This is the day-by-day companion to the plan in `eregister-78958-cutover.md`
(prerequisites, roles, rollback outline, sign-off). It covers the daily checks, the
pass and fail criteria, how sending is switched, the rollback and who is told what. It
names roles only, never people, because the repository is public.

Related pages: the observers' guide `eregister-observer-quick-guide.md`, the hour-by-hour
comparison `eregister-parallel-run-comparison.md` (script
`apps/api/fastapi/scripts/compare_parallel_run.py`, issue #4227, PR #4259), and
`eregister-wmo-conformance.md`.

Decisions this runbook relies on:

- The run starts **Monday 4 January 2027, 00 UTC**; the go decision is **Monday 18 January**,
  after two clean weeks (plan, section 4.2).
- During the run approved hours are **recorded only**: no WIS2 file and no email from
  eRegister. The EDIS email and the CMO report go on, so WMO gets every hour as today (#4228).
- Sending is a per-station switch, `sends_enabled`, on by default (PR #4261). It is
  turned off for 78958 before the run and on at cutover.
- With sending off, approving an hour attempts no send, so the WIS2 and email settings
  are not needed for the run. They are needed before sending goes on (section 5, step 2,
  names them).
- Observers are trained in sessions on staging, before 4 January.

## 1. Roles used here

| Role | Does |
| --- | --- |
| Platform runtime (Barrels) | Deploys, checks the worker and the API, asks a switch holder for the flip on the GMS lead's word, does the whole comparison with the Excel sheet (check 5), keeps the daily record of the checks |
| Switch holder | Any account with `eregister.stations.sending` (granted with `eregister-qc`). Two people hold it, so the flip never waits for one person |
| Reviewer (duty or senior forecaster, `eregister-qc`) | Does daily checks 1 and 3, reviews the day (check 4), explains each difference of check 5 and logs the results |
| Observers (`eregister-observer`) | Keep the paper register and the Excel sheet as today; enter and approve each hour in eRegister as in the observers' guide |
| EDIS sender (whoever sends the hourly SYNOP by EDIS email today; the GMS lead says who that is) | Sends every hour as today, also after eRegister has started to send. Stops only when the GMS lead says "Stop the email from hour X" (section 5, step 8), and starts again on the GMS lead's word (section 7) |
| CMO sender (whoever brings the hour to the CMO server today, at GMS or at CMO; the GMS lead finds out who that is) | Goes on as today during the run. Stops only when the GMS lead says "Stop the CMO report from hour X" (section 5, step 5), and starts again on the GMS lead's word (section 7) |
| wis2box operator | Runs the wis2box that publishes `gd-metservice`; today that is on a CMO server. Named by the GMS lead with CMO (section 5, step 1) |
| GMS lead (`gms-lead`) | Does daily check 2 and the QC flags of check 4; hands the platform runtime the Excel sheet for check 5; says when the Excel sheet and the paper register may stop; weekly review, calls rollback, recommends go or no-go |
| Owner | Approves the go decision and the cutover hour |

**A GMS lead does two of the daily checks and hands over the Excel sheet for a third.** Missing
hours (check 2) needs `eregister.missing_hours.read` and the QC flags (check 4)
`eregister.qc_limits.read`. Only the `gms-lead` role holds these, and no role is widened for
the run, so a GMS lead must be available every day of it. **The owner confirms this before
4 January.** The export of check 5 needs `eregister.observations.export`, also a `gms-lead`
key: if the platform runtime has no account with it, the GMS lead saves the export too.

**Nobody at GMS needs the repository or a script.**

## 2. Before the first hour (Saturday 2 to Sunday 3 January)

**The owner's steps.** Nobody else does or decides these:

| # | Step | By |
| --- | --- | --- |
| 1 | Confirm that 78958 is reported to WMO today | Done on 22 December 2026: yes, by email through EDIS |
| 2 | Have sending turned off for 78958 in production (step 2 below) | 27 December if hours are being approved there now, else before 20:00 on 3 January |
| 3 | Confirm that a GMS lead does checks 2 and 4 (QC flags) and hands over the Excel sheet (check 5) every day of the run (section 1) | 2 January |
| 4 | Decide whether the missing-hour alert is on from the first hour (recommended), and create its flag (plan, section 4.3) | 2 January |
| 5 | Set the WIS2 and email values in production (plan, section 1.2) | Before cutover, not before the run |
| 6 | Settle the points of section 5, step 1, with the GMS lead, who then writes to WMO's Secretariat, the telecommunication hub and CMO. They hold up the cutover, never the run | From the first week of January: an answer can take time. How the hour gets to the CMO server is asked now |

The plan's section 1 is ticked, except section 1.2, which is needed before cutover only.
Everything here except rows 5 and 6 is done before 20:00 on Sunday 3 January, the run's first hour.
In addition,
with the evidence kept in the issue:

1. Read the switch: in GMS Admin open the hourly register (`/wxproducts/hourly`). The
   **Sending** card says "sending is on" (the default). The card shows only to switch
   holders.
2. A switch holder presses **Turn sending off** and confirms. The key is
   `eregister.stations.sending`; the change is audited (entity
   `eregister_station_settings`). Reload the page: the card says "off" and a yellow banner
   says that sending is switched off.
   An hour approved while sending was on and not set up leaves two refused sends, and the
   daily send monitor counts each one for seven days (#2789, #2791). If hours are being
   approved in production before the run, switch off at least seven days before it.
3. Prove it on staging first (Wednesday 30 December rehearsal): approve a test hour with
   the switch off and check that no send row of any kind appears (`GET /observations/{id}/sends`:
   neither WIS2 nor email). Then press publish and email by hand and check both refusals.
   Staging has no wis2box storage and no recipients, on purpose, so the rehearsal proves
   recording and the refusals only, never a real send.
4. Confirm the missing-hour alert flag decision (plan, section 4.3) and that the observers
   know approval does not send anything.

The switch is a database setting, not an environment value: it changes with no deploy,
and a restart does not reset it.

**A whole day on staging with one command.** It does the first half of step 3 for a full day:
it records and approves 24 made-up hours for a past UTC day, as an observer does, and then does
daily checks 1 to 3 and the export of check 5 (section 3), one line each: PASS or FAIL.
Pressing publish and email by hand and seeing both refused stays a step for a person.

Run it in bash from `apps/api/fastapi`, from 00:30 UTC after the chosen day, with that day in
place of the date. Run `uv sync --frozen --package fast-back` once before, so that nothing is
installed while the account is in use. The command asks for the account and forgets it when it
ends; leave the code empty for an account without an authenticator:

```bash
(read -rp "Email: " REHEARSAL_EMAIL; IFS= read -rsp "Password: " REHEARSAL_PASSWORD; echo; read -rp "Code: " REHEARSAL_CODE; export REHEARSAL_EMAIL REHEARSAL_PASSWORD REHEARSAL_CODE; uv run --frozen --package fast-back python scripts/rehearse_observation_day.py --day 2026-12-29)
```

- **Sending has to be off on staging before the chosen day begins** (20:00 in Grenada the
  evening before). A switch holder there (`eregister-qc`) turns it off; the account of the
  rehearsal cannot. A day on which sending was still on is refused, because check 3 could not pass.
- It only talks to staging. It also refuses to start while sending is on, or when the day
  already holds an hour, also a rejected one.
- Use your own staging account with `eregister-observer` and `gms-lead` (GMS Admin on staging,
  Users, Manage roles and access), never a borrowed one and never a superuser account. Take a role that you only needed for
  this away again afterwards. Never put the password in a file here.
- **The hours stay in staging's register as approved reports of the real station.** Never
  publish, email, recover, correct or approve one afterwards. Before sending goes on again on
  staging, confirm where staging sends. Staging's public weather pages show these hours too,
  and its export does not mark them as made up: never use it for check 5. Use a new day each
  time, and one that the observers do not practise on.
- Exit status: 0 every check passed, 1 a check failed or the run stopped part way, 2 it refused
  to start and recorded nothing. **After a FAIL in check 1 or 3, or a run that stopped, stay on
  staging:** make sure that sending is off there (a switch holder on staging can turn it off),
  look at the sends of that day's hours there and reject a leftover draft. **Change nothing in
  production:** sections 6 and 7 are about the real run, not about this rehearsal.

## 3. Daily checks (each UTC day, after 00:30 UTC for the day before)

The reviewer does them, except check 2 and the QC flags of check 4, which a GMS lead does,
and checks 5 and 6, which the platform runtime does (section 1). 00:30 UTC is 20:30 in
Grenada on the day itself.

Log each check as pass or fail with the date. A fail needs a reason in the log.

1. **Switch still off** (this check ends at the flip, section 5, step 5). Reload the hourly
   register: an open page does not notice a change. It shows the yellow "Sending is switched
   off" banner. If it does not, read `sends_enabled` in
   `GET /api/v1/eregister/stations/78958/settings`: a missing banner proves nothing. If
   `sends_enabled` is `true`, or cannot be read, **a switch holder turns sending off at
   once**, without waiting for anyone, and reads `sends_enabled: false`. Then tell the platform
   runtime and the GMS lead, because an approval may have queued a send. Check
   `GET /observations/{id}/sends` for the day's hours and follow section 7 if anything went
   out. If turning off fails too, or `false` cannot be read back, tell the platform runtime and
   the GMS lead at once. The check stays failed until `false` is read, and until then nobody
   approves an hour: the GMS lead tells the observer on duty to save each hour in eRegister
   without approving it, and tells them when to approve again. After any error while turning
   sending off, follow "If turning off ends in an error" in section 6.
2. **Every hour accepted.** GMS Admin, Missing hours (`/wxproducts/hourly/missing`), for the
   UTC day: every hour reads "Recorded, not sent (accepted)". In the API
   (`GET /api/v1/eregister/org/missing-hours`) that is status `recorded` **and**
   `observation_state: accepted`. Do not press Recover during the run: it is for hours
   that must be sent, and it is refused while sending is off. Status `recorded`
   alone is not proof: the view also counts `draft` and `qc_pending` hours as recorded
   (`missing_hours.LIVE_STATES`), and an hour with no record at all is `missing`. An hour
   that is `missing`, `draft` or `qc_pending` is chased with the observer on duty the same
   day; it fails the check until accepted.
3. **No stray sends** (at the flip this check is replaced by section 5, step 10). Two reads.
   (a) GMS Admin, WMO deliveries (`/wxproducts/hourly/deliveries`): the day shows 24 under
   "Sending off" and nothing on time or late; any on-time or late report is a fail
   (eRegister sends nothing during the run).
   "Sending off" counts every unsent hour, also one that nobody recorded, so it never
   replaces check 2. (b) `wmo-deliveries` never shows queued or failed
   rows, so for each of the day's 24 hours also open `GET /observations/{id}/sends` and
   confirm there is no WIS2 or email row in any status (`queued`, `retrying`, `sent`,
   `failed`). A row in any status is a fail and follows check 1.
4. **Review of the day.** `POST /observations/review-day` (reviewer is not the accepting
   observer). The `date` is a **Grenada local day** (UTC-4), not a UTC day: it reviews
   04:00 UTC of that date up to, not including, 04:00 UTC of the next date. Run it after
   04:30 UTC for the local day just ended, and note that it covers hours 00 to 03 UTC of
   the following UTC day, so one local day never lines up with the UTC day of checks 2, 3
   and 5. The GMS lead reads the QC flags (GMS Admin, `/quality-limits`); they are advisory.
   Note anything an observer should be coached on. The comparison with the US aviation
   weather data (`GET /awc-crosscheck`) is not a daily check: it has no page and is an
   optional read when a METAR looks wrong.
5. **Comparison with the Excel sheet.** Compare a UTC day **when the sheet for that day is
   complete**: up to and with the 19:00 hour in Grenada. If the sheet is filled in every hour, that
   is the same evening; if it is filled in later from paper, it is later. So this check may be logged
   after checks 1 to 4, but **every one of the 14 days is compared before the decision on
   18 January**. The platform runtime does the comparison; GMS only hands over the Excel sheet,
   privately. **The GMS lead** does that as soon as the day is complete in it: open the month's workbook at the hourly sheet, then File, Save a Copy,
   "CSV UTF-8 (Comma delimited)". Save a **copy**: "Save As" turns the open workbook itself
   into a CSV. This should take about two minutes a day (an estimate, not timed yet). A copy
   of the whole workbook is fine too; the platform runtime then saves the CSV. Where the two
   differ, the **paper register** says which one is right. Run the compare script of
   `eregister-parallel-run-comparison.md` for the day:
   1. Keep the Excel sheet (CSV) and the export outside the repository. The differences file
      goes to the reviewer privately; never attach any of the three to an issue or a pull
      request.
   2. Export accepted hours: `GET /api/v1/eregister/export?station_id=78958&format=json&start=<day>T00:00:00Z&end=<next day>T00:00:00Z`
      (UTC dates), saved as a `.json` file.
   3. From `apps/api/fastapi`, on the host:
      `uv run --frozen --package fast-back python scripts/compare_parallel_run.py --sheet <sheet.csv> --export <export.json> --report <differences.csv> --start <day>T00:00:00Z --end <next day>T00:00:00Z`
   4. Exit status 0 is a pass, and the first line then reads "Hours in both
      records: 24 of 24".
      Status 1 lists each difference as a line with hour, element, both values and the
      reason, including an hour that neither record holds; explain every line (a slip in
      one of the records, or an eRegister fault). Status 2 is a problem with a file or the dates: fix and rerun,
      do not skip the day.
      Whatever the status, also read the lines marked "not counted": a rule let that value
      pass and names itself there. Raise any that looks wrong with the GMS lead.
6. **Platform health.** The platform runtime confirms the API answers, the worker is
   running and the flag sweep `eregister-observation-alerts` fired for any missing hour.

Sunday evenings the reviewer posts the week's table (day, checks 1 to 5, differences,
explanations) in the issue. The issue is public: write no names, shifts or anything else
about an observer there, only the hour, the element and the kind of cause. Monday 11 and Monday 18 January the GMS lead also reads
`GET /org/qms-metrics` and `GET /org/missing-hours` (plan, section 3, step 7). During the
run read `archive_completeness` only; `products_on_time` stays at zero until sending is on.

## 4. Pass and fail criteria for cutover

Decision date: Monday 18 January 2027. Go needs all of these (they repeat plan section 4.2
in checkable form):

| # | Criterion | Evidence |
| --- | --- | --- |
| 1 | Fourteen consecutive UTC days (4 to 17 January) with checks 1 to 4 passed, or every exception explained, fixed and not repeated | Daily log |
| 2 | Comparison: every difference explained; none traced to an eRegister fault; data-entry differences fall week on week | Differences reports |
| 3 | Every hour of the 14 days accepted in eRegister: each of the 336 hours has `observation_state: accepted` in `missing-hours` (a `recorded` status alone is not enough, it includes draft and qc_pending), and the alert-flag success metric holds (all hours recorded for 7 days) | `missing-hours` daily log, flag metric |
| 4 | `qms-metrics` `archive_completeness` is 100% in both weeks (hours with an accepted or historical SYNOP in the register). The `products_on_time` metric is **not** a criterion: it reads only eRegister `sent` WIS2 rows (`qms.py`, `deliveries.py`), and the run sends none, so it reads 0% by construction. On time is judged at cutover instead (section 5, step 7) | Weekly reading |
| 5 | No open incident for eRegister, no unresolved QC flag that points to a fault | `incident-runbook.md`, `qc-flags` |
| 6 | Cutover preconditions in section 5 are ready (wis2box up, recipients set, monitoring configured) | Section 5 checklist |
| 7 | Observers and reviewers say they are ready; the GMS lead recommends; the owner approves | Issue comments |

Fail (any one is enough):

- Any hour sent by eRegister during the run, or the switch found on.
- A difference that traces to an eRegister fault with no fix verified by a clean day.
- A missing hour that eRegister, not the observer, caused.
- A data-loss or wrong-value defect in the register.

On fail: extend the run by one week and decide again the following Monday, or stop (section
7). The paper register stays the record either way, and the EDIS email and the CMO report go on. Do not turn sending on to "test" it on
production: rehearse on staging.

## 5. Cutover (after the owner's go)

The cutover has **two moments, never in one step**:

| | What happens | When |
| --- | --- | --- |
| **A. Sending goes on** | eRegister starts to send on WIS2, and **the CMO report stops at the same hour**. The EDIS email goes on | At an agreed hour after the owner's go (steps 1 to 6) |
| **B. The EDIS email stops** | Only the SYNOP email. **METAR, SPECI and TAF go on through EDIS:** eRegister does not send them | When the GMS lead says so (steps 7 and 8) |

**One word for everybody.** The SYNOP email through EDIS stops only when the GMS lead says: **"Stop
the email from hour X."** From that hour it is not sent. Until that word, it is sent every hour.
Whoever is not sure whether the word was given calls the GMS lead, and sends the hour if they cannot
reach them. Nobody stops the email by the clock, because an agreed hour has come, or because
eRegister says `sent`. The GMS lead gives the word only after step 8, names hour X in UTC and in
Grenada time, and decides every doubt by one rule: a missing hour is worse than a double one.

**`sent` does not prove that WMO has the report.** It only says that the file was stored for
wis2box. With the wrong wis2box, or a conversion that fails, every hour reads `sent` and nobody
outside gets it. Only what is seen from outside our own systems counts (below, "See a report
from outside").

**From A to B each hour goes to WMO by both ways, by EDIS email and on WIS2, with the same values.**
That is what happens today already: for WMO nothing changes at A but who sends the WIS2 report. WMO
asks for it too: its [transition guidance](https://community.wmo.int/en/GTS_WIS2_Transition_Guidance)
says that a service keeps the older route running in parallel with WIS2 until the WMO Secretariat
writes that it may switch. Stopping the email first could lose hours without anybody seeing it.

**Never two senders on WIS2 for the same hour.** The CMO report and eRegister's have the same centre
name, station and hour, so WMO's network takes them for the same report. One would replace the other
or be dropped, and nobody could see from outside whether eRegister works.

From 18 January to A, sending stays off, observers keep all three records, the EDIS email and the
CMO report go on, and so do daily checks 1 to 3. **The order of stopping is always: the CMO report
(at A), the EDIS email (at B), then the Excel sheet, then the paper register.** The EDIS message may
be made from the Excel sheet, so the sheet never stops before the email.

**A correction between A and B goes by both ways:** it is made and approved in eRegister, and the EDIS
sender sends the same values by email, marked as a correction. After B, eRegister alone.

Write every agreed hour in UTC **and** in Grenada time, for example "12:00 UTC, 08:00 in
Grenada, on Wednesday 20 January".

1. **Settle first, from the first week of January,** because an answer from outside takes time. These
   points hold up the cutover, never the run:
   - **When WMO lets the email stop.** The GMS lead tells the telecommunication hub that takes in
     the EDIS email and the WMO Secretariat that GMS plans to stop it (the guidance names both),
     and asks for the Secretariat's written answer.
   - **The bulletin header.** Centres that are still on WMO's older network get 78958 from WIS2 only
     when our notification carries the header of the bulletin (today for example `SNGD01 TGPY`).
     The GMS lead asks which headers to use, and the wis2box operator sets them on wis2box
     (`gts_headers_mapping.csv`, from wis2box 1.3.0) shortly before B, not at A: with the header,
     our WIS2 report goes onto the older network as well, beside the email.
   - **How does the hour get to the CMO server today, and who does it?** Not known: from outside only
     the result can be seen. The answer says who stops it at A.
   - **Who stops it at A?** The GMS lead agrees the hour with CMO in advance, with one named person on
     each side who can be reached at that hour. The names are kept outside this repository.
   - **Which wis2box does eRegister use?** `gd-metservice` is published today by a wis2box on a CMO
     server. Either eRegister hands its files to that one, or GMS gets a registered one of its own
     that takes over the name at A. The owner and the GMS lead settle this with CMO and WMO. Until
     then there is no A.
   - **Which heights are right?** eRegister sends 12.0 m for the station and 12.2 m for the barometer;
     the CMO report says 6.0 m and 7.0 m, and a slightly different position. Forecasting centres use
     the barometer's height with the pressure, so GMS confirms the right values, the same as in
     WMO's station list (OSCAR/Surface), before A.
2. **Preconditions for A** (plan, section 1.2), in production:
   - `WIS2BOX_S3_ENDPOINT_URL`, `WIS2BOX_S3_BUCKET`, `WIS2BOX_TOPIC_HIERARCHY`,
     `WIS2BOX_S3_ACCESS_KEY_ID` and `WIS2BOX_S3_SECRET_ACCESS_KEY` set (the bucket and the topic
     have a default in the code: confirm them).
   - **It is the right wis2box.** A local wis2box is not known to WMO's network (ADR-0010). The right
     one is the one that publishes as `gd-metservice` at A (step 1). The platform runtime reads the
     address in `WIS2BOX_S3_ENDPOINT_URL`, and the wis2box operator confirms that it is this one.
     The issue says "confirmed", never the address.
   - **The storage is reached, without publishing a report.** Never test with a file under the
     live topic: it could go out as a real report of 78958. The platform runtime stores one small
     text file under a name that belongs to no dataset (for example `connection-test/<date>.txt`),
     after the wis2box operator has confirmed that nothing is published for such a name. The
     operator sees it arrive and removes it.
   - **The look from outside works** (below): today it shows the CMO report every hour.
   - **`WIS2BOX_CAP_TOPIC_HIERARCHY` stays unset**: it is the switch for handing CAP warnings
     to wis2box, which uses the same storage settings.
   - `EREGISTER_OBS_RECIPIENTS` set, **never with the EDIS address in it**: eRegister's own email is
     made for people to read, has no bulletin header and would be one more report.
   - `EREGISTER_SEND_REQUIRE_ACCEPTED` true, worker job `send_wis2_publications` running, the
     `eregister-sends` and `wis2-sends` monitors configured, and the missing-hour alert on (plan,
     section 4.3).

   Do not switch on without them: every approval would then store refused sends and alert duty,
   and no report would go out on WIS2.
3. **Agree the first hour** that eRegister sends: a quiet one, with the EDIS sender, the GMS lead,
   the wis2box operator and the platform runtime on hand. Write it in the issue. The GMS lead tells
   every observer, EDIS sender, CMO sender, reviewer and switch holder this hour, and that **the EDIS email
   goes on**.
4. **Close the earlier hours first.** Every hour before the agreed one is approved, from the
   run and from the days after it: check 2 shows no missing, draft or waiting hour. **After
   the flip, approving any earlier hour sends it**, also a leftover draft or an hour keyed
   late from paper.
5. **Flip (A)**, after the hour before the agreed one is approved and before the agreed hour
   itself:
   - Just before it, the GMS lead tells the observer on duty, the reviewer and **every switch
     holder** that sending is about to go on. The observer does not approve the agreed hour
     until told that it is on. From now on, everyone asks the GMS lead before they enter, change
     or approve an earlier hour (step 6).
   - A switch holder, on the GMS lead's word: **Turn sending on** on the Sending card in GMS
     Admin. Then read `sends_enabled: true` in
     `GET /api/v1/eregister/stations/78958/settings`. The setting is the proof, not the card.
   - Only after `true` is read, and before the agreed hour, the GMS lead says to the CMO sender:
     **"Stop the CMO report from hour X"**, with X in UTC and in Grenada time, and has it repeated,
     also by the named person at CMO. The CMO report of the hour before still goes out.
   - The GMS lead tells the same people at once that sending is on and stays on, and that the EDIS
     email goes on. Daily check 1 ends here: a switch holder who has not heard would see no banner
     and turn sending off.
   - **If the flip is late or fails, or `true` cannot be read back,** the CMO sender is not told to
     stop, and no hour is lost: the CMO report and the email go on. A switch holder makes sure that
     sending is off and reads `false` (section 6 if that fails too). The GMS lead then tells the
     observer to approve as before, which only records, and names a new first hour. Start again at
     step 3.
6. **Do not send any hour before the agreed one.** It went to WMO in both ways, and a second
   report days later helps nobody. Nothing in eRegister stops this yet (section 9, item 6). So after
   the flip, for any earlier hour: never press publish, email or Recover, and do not key,
   approve, correct or reopen one before the GMS lead has settled it with the platform runtime.
7. **Watch the first three hours.** An hour is clean when all of this is true:
   - it is accepted, and `GET /observations/{id}/sends` shows WIS2 `sent` within 30 minutes and
     email `sent`; `wmo-deliveries` counts it on time (this is where on time is first measurable);
   - **the platform runtime has seen its notification and its report from outside**, the values
     are the approved ones, and it is eRegister's report and not the CMO report (below);
   - the EDIS sender confirms that the email of the same hour went out with the same values. If
     they differ, the paper register says which is right, and the wrong one is corrected.

   Three clean hours in a row are needed; after one that is not clean, count again. If the cause
   is not found the same day, turn sending off, and the CMO report starts again (section 7). Nothing
   is lost: the email went on.

   **If the agreed hour was approved before the flip,** eRegister did not send it. Do not send it
   by hand or with Recover: the send buttons on the hourly register save what the form holds
   first, and that can replace the approved hour with a correction. The email carried that hour.
   The next hour that is not approved yet becomes the agreed one. Write it in the issue, and the
   GMS lead tells everyone from step 5.
8. **Stop the EDIS email (B)**, on the GMS lead's word only, and only when all of this is true:
   - three clean hours in a row, and every hour since then seen from outside too;
   - WMO's [transition page](https://wdqms.wmo.int/transition/gts-to-wis2/synop) shows 78958 as
     reporting by **both** ways. That page shows what a forecasting centre really received;
   - the WMO Secretariat has written that the email may stop, and the owner agrees;
   - last of all, the bulletin header is set (step 1), and the next hour shows it from outside as
     `"gts"`. wis2box has to restart for it: do that right after an hour has been seen, never just
     before the next one.

   The GMS lead then says it, in person or by phone, to the EDIS sender and the observers on duty:
   **"Stop the email from hour X"**, with X in UTC and in Grenada time. The EDIS sender repeats the
   hour. Then the staff notice. Until the EDIS sender has heard it from the GMS lead, the email
   goes on.

   The Excel sheet may stop from this hour on, never before, when the GMS lead says so.
9. **Declare** the cutover in the issue once three hours without the email are seen from outside.
   The paper register stays as the fallback for at least one more week (recorded, not sent), then
   the owner and the GMS lead decide what happens to it.
10. **Every day from the flip on,** after 00:30 UTC for the UTC day before:
    - **No hour is missing.** The GMS lead opens Missing hours (`/wxproducts/hourly/missing`): every
      hour from the agreed one on reads "Sent" or "Sent late". "Recorded, not sent" and "Missing" are
      a fail, and go to the table below at once. The missing-hour alert is no replacement: it is
      silent as soon as the hour has a draft.
    - **Every hour was seen from outside.** The platform runtime counts the hours in the saved lines:
      24 for a full day. This goes on until the email has been stopped for a week. Then the owner and
      the GMS lead decide how it goes on (section 9, item 8).
    - **No earlier hour went out,** for a week. The reviewer opens WMO deliveries
      (`/wxproducts/hourly/deliveries`), which shows 30 days. Before the flip day no day has a report
      on time or late, and the flip day has none more than its hours from the agreed one on. If one
      is there, tell the platform runtime and the GMS lead, and do not correct or resend that hour
      before they answer.

### See a report from outside

**Who:** the platform runtime, on a computer with ordinary internet, outside the servers of GMS and
Barrels. Every WIS2 notification of every country passes WMO's Global Brokers, and everybody may
read them there with the user and password `everyone`
([WMO's wis2box documentation](https://docs.wis2box.wis.wmo.int/en/latest/user/downloading-data.html)).
The `mosquitto_sub` program is in the package `mosquitto-clients`.

1. **Try it before the day.** This prints one report of any country and stops, mostly within a
   minute:

   ```bash
   mosquitto_sub -h globalbroker.meteo.fr -p 8883 --capath /etc/ssl/certs -u everyone -P everyone -v -C 1 -t 'cache/a/wis2/+/data/core/weather/surface-based-observations/synop'
   ```

2. **On the day,** start this before the agreed hour and leave it running. It prints our own
   notifications and keeps them in a file:

   ```bash
   mosquitto_sub -h globalbroker.meteo.fr -p 8883 --capath /etc/ssl/certs -u everyone -P everyone -v -t 'origin/a/wis2/gd-metservice/#' -t 'cache/a/wis2/gd-metservice/#' | tee -a ~/78958-from-outside.log
   ```

3. **For each hour, look for two kinds of line,** both with
   `"wigos_station_identifier": "0-20000-0-78958"` and the hour in `"datetime"` (UTC):
   - the line starts with `origin/a/wis2/gd-metservice/`: the **notification** left our wis2box and
     reached WMO's network;
   - the line starts with `cache/a/wis2/gd-metservice/` and has `"global-cache"` in it: a WMO cache
     took a copy of the **report**.
4. **Open the report.** Download it from the `"canonical"` link of the `cache` line (WMO keeps it
   for at least 24 hours). Compare it with the CSV file of that hour, which the wis2box operator takes
   from `wis2box-incoming`: `scripts/wis2-setup/check_bufr.py` (its first lines say how to run it).
5. **Whose report is it?** Until A the same lines show the CMO report, under the same name. An hour
   counts as eRegister's only when all of this is true:
   - **the file is ours.** eRegister's holds the sequence `307084` and the position 12.0042, -61.7862;
     the CMO file of 22 December 2026 holds `307096` and 12.0000, -61.7833. Step 4 compares both, so
     it fails on a CMO file;
   - **the time of issue fits:** `"pubtime"` in the `origin` line is later than the time at which
     eRegister shows WIS2 `sent`, by minutes and not by hours;
   - **the address fits:** the `"canonical"` link of the `origin` line leads to the wis2box agreed in
     step 1 of the cutover. If that is a wis2box of GMS's own, a link to the CMO server means the CMO
     report; if eRegister uses the CMO one, the address is the same for both and proves nothing;
   - **there is one sender:** one `"pubtime"` for the hour, or a correction that explains a second one.
     If not, ask the CMO sender at once.
6. **Write in the issue, for each hour:** the hour in UTC and in Grenada time, notification seen,
   report seen, values equal, eRegister's own. The GMS lead reads this before saying anything
   about the email.

**A report of 78958 under another name does not count.** Two gateways, `de-dwd-gts-to-wis2` and
`jp-jma-gts-to-wis2`, put what arrives by EDIS email on WIS2 too. That is the email, seen from
outside, not eRegister: on 22 December 2026 the 17:00 UTC email was seen that way at 17:11 UTC.
The same look, with `jp-jma-gts-to-wis2/data/core/S/+/G/D/#` in place of
`gd-metservice/#`, shows whether an EDIS email arrived.

### An hour that is not sent, or not seen

**While the EDIS email goes on,** the hour has reached WMO: find the cause without hurry and do not
send the hour a second time by email. The CMO sender enters nothing for it, unless the GMS lead goes back (section 7).
**After B** nothing else carries it, so somebody acts within the hour. The platform runtime finds the cause; **the GMS lead alone decides whether the hour goes
by EDIS email**. Always look from outside first: a transfer can end in an error after the file has
arrived, and then the hour is out.

| What you see | What to do |
| --- | --- |
| Nothing recorded, or a draft | The observer enters it from the paper register and approves it. eRegister sends it, late. No email |
| `queued` or `retrying`, 30 minutes after it was approved | eRegister tries again by itself. **No email yet:** the file can still go out, and WMO would get the hour twice. If it has not gone within the next hour, the GMS lead decides between waiting and going back to the email: first sending off, `false` read back and no `queued` or `retrying` row left for the hour (section 6), then the email, for this hour and all that follow (section 7) |
| `failed`, or refused | eRegister does not try again. Once the cause is gone, a GMS lead presses **Recover** for that hour on Missing hours: it sends the approved version, once. If that does not work within the hour, the EDIS sender sends this hour by email, on the GMS lead's word |
| `sent`, but not seen from outside after 30 minutes | eRegister does not send it again. The wis2box operator finds out why it was not published. If it is not out within the hour, the EDIS sender sends it by email, on the GMS lead's word. If the next hour is not seen either, go back to the email (section 7) |

An hour that went out by email after B is written in the issue, in both times. Missing hours may go
on showing it as "Recorded, not sent". Nobody publishes, recovers, corrects or approves it in
eRegister afterwards before the GMS lead has agreed.

## 6. Who flips `sends_enabled`, and how

| Step | Who | Call |
| --- | --- | --- |
| Off, before 20:00 on Sunday 3 January | Switch holder, asked by the platform runtime | GMS Admin, hourly register, Sending card: **Turn sending off** |
| Read | Anyone with register access | `GET /api/v1/eregister/stations/78958/settings` (`sends_enabled`). The banner on the page, just reloaded, proves "off"; no banner does not prove "on" |
| On, at cutover | Switch holder, on the GMS lead's word after the owner's go | Same card: **Turn sending on** |
| Off again, if found on during the run | Switch holder, at once, without waiting for anyone | Same card: **Turn sending off** |
| Off again, rollback | Switch holder, on the GMS lead's word, at any hour | Same card: **Turn sending off** |

The card calls `PUT /api/v1/eregister/stations/78958/sending` with `{"enabled": false}` or
`{"enabled": true}`. Never share a login.

**If turning off ends in an error,** sending can be off while an email or a file still waits to go
out. Look at `GET /observations/{id}/sends` for the latest hours. If a row says `queued`,
or you cannot tell, a switch holder makes the "off" call above once more, with the
platform runtime's help: repeating it is safe, and it cancels what is still waiting. The card may
offer only **Turn sending on** by then. Do not press it.

Every change records the person, the time and the before and after values in the audit
trail, and each refused WIS2 send is audited (entity `eregister_send_refused`).

## 7. Rollback

Two kinds, as the plan says: the run is a decision, not a repair.

**During the run.** The paper register and the Excel sheet stay the record, and the EDIS email and
the CMO report go to WMO. Either stop entering in eRegister, or continue record-only. Nothing has to be
undone elsewhere.

If eRegister sent an hour by mistake:

1. **A switch holder turns sending off at once** and reads `sends_enabled: false`. While it is
   on, every approval and every correction sends another report.
2. Do not resend or delete the hour. Tell the GMS lead and the owner the same day, and write
   the cause in the issue.
3. If its values were wrong, correct them in eRegister only after sending is off. That is
   then recorded only: **the GMS lead has the correction sent by EDIS email.** The same holds
   for any wrong report during the run.

**After sending has gone on, while the EDIS email still goes** (section 5, between A and B). The GMS
lead calls it. A switch holder turns sending off and reads `sends_enabled: false`. **Then the GMS lead
asks the named person at CMO and the CMO sender to start the CMO report again, from the first hour
that was not approved yet when `false` was read,** in UTC and in Grenada time.
The email has carried every hour, so nothing is sent again. If eRegister sent a wrong value, the correction goes
by EDIS email, and the GMS lead settles with the platform runtime how the WIS2 report is corrected.
The observers go on as in the run, and a new first hour starts again at section 5, step 3.

**After the EDIS email has stopped** (after B).

1. The GMS lead calls it. A switch holder turns sending off and reads `sends_enabled: false`.
   Approvals stop queuing sends at once, and files and emails still waiting are cancelled. If
   turning off ends in an error, they may not be: follow section 6. A file whose transfer has
   already started still goes out, and a sent file cannot be unsent.
2. The EDIS email of the SYNOP starts again. **Its first hour is the first one that was not approved
   yet when `sends_enabled: false` was read.** The GMS lead names it, in UTC and in Grenada time, to
   the EDIS sender and the observers, and tells the wis2box operator to take the bulletin header off
   again. The GMS lead asks CMO to start the CMO report again from the same hour. So that this stays
   possible, nothing about that route is taken down before the paper register stops. If the Excel sheet had stopped, it starts again with the email.
   **No hour before it may stay unsent.** Once that hour has passed, the reviewer first approves
   or rejects every
   open correction, then goes through every UTC hour from the first one without the email up to it,
   and lists each one that:
   - has no record in eRegister, or
   - has no WIS2 row with status `sent` (`GET /observations/{id}/sends`): its file was
     cancelled, or it was approved with sending off and has no row at all, or
   - has a `sent` row but was **not seen from outside** (section 5), or
   - was corrected, and the latest correction has no `sent` row or was not seen from outside.

   The deliveries page is no proof: such an hour may show as "Sending off" or as missing. The
   platform runtime checks each one in the saved lines from outside, and on wis2box. A correction
   has the same file name as the original, so a file there does not prove that the correction
   arrived. Take an hour off the
   list only when the platform runtime confirms that its latest approved values went out, from
   eRegister or by EDIS email. The EDIS sender then sends **one** report for each hour left:
   - nothing went out: the latest approved values, or the paper register when eRegister has none;
   - earlier values went out, by either route: the latest approved values, marked as a
     correction.
3. Hours entered in eRegister while no EDIS email went out are checked against the paper
   register, and with the comparison script if the Excel sheet was still kept. Any hour that
   went out neither way is raised with the GMS lead.
4. Wrong data is never deleted. A draft is rejected (`.../reject`); an approved hour is
   corrected (`.../correct`), because reject is refused for it, and reopen is refused once its
   file is queued or sent. With sending off the correction is recorded only: the GMS lead has
   it sent by EDIS email.
5. Record the reason in #3041 and fix before trying again; a second attempt restarts the
   14-day clock unless the owner agrees otherwise.

**If GMS Admin or the API is down after the EDIS email has stopped.** While the email still goes, an
outage loses nothing: observers go on as in the guide. After B:

1. **The observer** writes the hour in the paper register, and in the Excel sheet if it is still
   kept, and calls the GMS lead at once, before sending or leaving out the hour. If they cannot reach
   the GMS lead within 30 minutes, they have the hour sent by EDIS email and write that down. Nobody
   enters or approves a missed hour before the GMS lead says so.
2. **The platform runtime** tells the GMS lead how long it will take, and which hours were approved
   before the outage but not seen from outside. Such a file can still go out when the system comes
   back, so it is settled first: that hour is not sent by email before the platform runtime has
   answered.
3. **The GMS lead decides.** If the system is not back 30 minutes after the hour, the EDIS sender
   sends that hour by email, and each one after it until the GMS lead says stop. The GMS lead writes
   down every hour that went by email, in UTC and in Grenada time.
4. **When it is back,** the GMS lead says which of these it is, before anybody enters an hour:
   - **No hour went by email:** the observers enter the missed hours from the paper register and
     approve them. eRegister sends them, late.
   - **At least one hour went by email:** first a switch holder turns sending off and reads `false`.
     Then the observers enter and approve the missed hours, which only records them. The email goes
     on until sending is on again from a new agreed hour and three hours are seen from outside
     (section 5, steps 3 to 8, without asking WMO again).

If nobody can settle within three hours whether an hour went out, the GMS lead has it sent by email
all the same, with the same values.

## 8. Communications

| When | Who tells | Whom | What | Channel |
| --- | --- | --- | --- | --- |
| By Wednesday 23 December | GMS lead | Observers, reviewers | The notice below | Staff notice and the observer guide |
| Training sessions (before 4 January) | Platform runtime with the duty forecaster | Observers | Walkthrough on staging, using the observers' guide | Session on staging |
| Sunday 3 January | Platform runtime | GMS lead, owner | Prerequisites ticked, switch confirmed off | Issue comment |
| Sunday 3 January, before 20:00 in Grenada | GMS lead | All observers | The run starts with the 20:00 hour; the paper register, the Excel sheet, the EDIS email and the CMO report go on as today | Staff notice |
| Daily | Reviewer | GMS lead | Log of checks, only on a fail | Issue comment |
| Weekly (Sunday evening) | Reviewer | GMS lead, owner | Weekly table and recommendation | Issue comment |
| Monday 18 January | GMS lead | Owner | Go or no-go recommendation against section 4 | Issue comment |
| Before the cutover hour | GMS lead | Observers, EDIS sender, CMO sender, reviewers, switch holders | The first hour eRegister sends, in UTC and in Grenada time, that **the EDIS email goes on**, and that the CMO report stops only on the GMS lead's word at the flip. Approve every hour as soon as it is observed | Staff notice |
| At the flip | GMS lead | Observer on duty, EDIS sender, CMO sender, reviewers, switch holders | Sending is on and stays on, so check 1 ends. "Stop the CMO report from hour X." The EDIS email goes on. Ask before entering or changing an earlier hour | In person or by phone, then staff notice |
| Cutover hour | Platform runtime | GMS lead, reviewers, switch holders, EDIS sender, wis2box operator | Switch flipped, first hour reference | Issue comment, plus a call at the first hour |
| When the EDIS email stops (section 5, step 8) | GMS lead | EDIS sender, observers, reviewers, platform runtime, wis2box operator | "Stop the email from hour X", in UTC and in Grenada time; METAR, SPECI and TAF go on; what to do when GMS Admin is down (section 7) | In person or by phone, repeated back, then staff notice |
| After the EDIS email has stopped | GMS lead | Observers, platform runtime | The day the Excel sheet stops. The paper register goes on | Staff notice |
| Any rollback | GMS lead | Owner, observers, reviewers, switch holders, platform runtime, EDIS sender, CMO sender | Reason, first hour of the CMO report again, and of the EDIS email if it had stopped, in UTC and in Grenada time | Same day, issue comment and staff notice |
| After declaring | GMS lead | Observers | eRegister is the one that sends; keep the paper register until the GMS lead says to stop | Staff notice |

Messages about WMO or other external parties go through the GMS lead; Barrels does not
contact them.

### The observers' notice (to go out by 23 December)

> **New eRegister starts Sunday 3 January at 20:00**
>
> Hi everyone,
>
> We're starting something new, and I'd love your help with it. From 20:00 on Sunday 3 January,
> please also put every hourly observation for Maurice Bishop International Airport (78958) into
> the new eRegister in GMS Admin.
>
> Everything you do now stays exactly the same: the paper register, the Excel sheet, the email
> through EDIS, and any other form or website where you enter the hour today. The new eRegister is
> the only extra step.
>
> **The dates**
>
> - First hour: Sunday 3 January at 20:00 Grenada time. That is 00:00 UTC on Monday 4 January, so
>   the new eRegister calls it Monday.
> - We compare two full weeks, up to the 19:00 observation on Sunday 17 January (23:00 UTC).
> - Please don't stop there. Keep all of it going, every hour, until your GMS lead tells you
>   otherwise.
>
> **For each hour**
>
> - Every hour counts, day and night. Press "Save and approve" as soon as you've done the
>   observation. A draft doesn't count.
> - Missed one? No stress. Put it in as soon as you can and let your GMS lead know.
> - Please leave the send buttons and "Recover" alone. The new eRegister sends nothing out until
>   your GMS lead says sending is on.
> - Once sending is on, check with your GMS lead before you add or change an earlier hour, and
>   never press a send button for one. It would send a second report.
>
> **When the SYNOP email stops**
>
> - Only when your GMS lead says: "Stop the email from hour X." From that hour you don't send it.
> - Until you've heard that, send it every hour, even after the new eRegister has started sending.
>   Not sure? Call your GMS lead, and if you can't reach them, send it.
> - METAR, SPECI and TAF stay on EDIS.
> - The Excel sheet stops after the email, and the paper register last of all. Your GMS lead will
>   tell you when.
>
> **If something isn't working**
>
> - The paper register is still the official record. Carry on with the paper register, the Excel
>   sheet and the email as you do now, and tell your GMS lead.
> - Can't sign in? Call your GMS lead, and please don't use someone else's account.
>
> **Before we start**
>
> - Sign in once with your own account, and come along to a practice session: [times].
> - Please practise only in that session, not in the real eRegister.
>
> Thanks so much, everyone. Any questions at all, just ask.

The GMS lead adds the practice session times and the shifts before it goes out; neither is
kept in this public repository.

## 9. Code gaps

Checked against `dev` on 22 December 2026.

| # | Gap | State |
| --- | --- | --- |
| 1 | The email on approval and by hand is not held by the switch | Closed (#4261): approval queues neither send, and both hand sends are refused with 409. Confirm at the staging rehearsal |
| 2 | No control in GMS Admin | Closed (#4319) |
| 3 | Plan wording on hand sends | Closed: the plan says they are refused |
| 4 | Monitors with sending off | Closed (#4319): sends cancelled by the switch are not counted as failures, and the deliveries page shows "Sending off". Checked in the code, not on a running stack: confirm at the staging rehearsal |
| 5 | The comparison is manual, and passed an hour that neither record held | The false pass is fixed (#4667). Saving the sheet and the export by hand stays, acceptable for 14 days |
| 6 | An hour from before the cutover can be sent once sending is on again: by publish, email or Recover, by a correction, or because it is approved only then (a leftover draft, or an hour keyed late) | **Open (#3041).** To be closed before sending goes on. Until then section 5, steps 4 and 6 are the only guard |
| 7 | The hourly register says "sending is on" when it could not read the switch | Closed in the code (#3041): the page and the card say that the switch could not be read, and it can then be turned off but not on. Check 1 and the flip still read the setting itself |
| 8 | Nothing in the code sees whether WMO received a report: `sent` means stored for wis2box. The missing-hour alert is silent when an hour has only a draft | **Open (#3041).** Until then people look: section 5, steps 7 and 10 |

## 10. Items outside the code

| Item | Issue |
| --- | --- |
| Per-station sending switch (PR #4261) and send refusal | #4228 |
| Comparison script (PR #4259) | #4227 |
| Observers' guide | #4226 |
| Production send monitoring configuration | #645 |
| Weather stack and wis2box on the home server | #4083 |
