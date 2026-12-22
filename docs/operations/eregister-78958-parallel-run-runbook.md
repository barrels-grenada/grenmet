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

**The three records, and the way to WMO.** 78958 has three records during the run, and this
page always calls them by these names:

| Name here | What it is | During the run | After the go decision |
| --- | --- | --- | --- |
| **Paper register** | The manual register, filled in by hand | As today. It settles any difference between the other two | Stays longest, as the fallback |
| **Excel sheet** | The eRegister in Excel: the month's workbook with one row per hour (the CL1 sheet) | As today. eRegister is compared with it every day | Stops first, when the GMS lead says so |
| **eRegister** | The new one, in GMS Admin (`/wxproducts/hourly`) | The only addition. It records and sends nothing | Sends from the agreed hour on (section 5) |

The **EDIS email** is not a record: it is how the hourly SYNOP report of 78958 goes to WMO
today. It goes on unchanged during the run and is the only sender until the switch.

**After the last hour, observers go on with all of it up to the first hour that eRegister
sends**, except the Excel sheet once the GMS lead has stopped it, and keep the paper register
until the GMS lead says to stop (section 5). The two weeks are what is judged.

The sending switch (#4261) and its control in GMS Admin (#4319) are in release v1.28.0.

**78958 is reported to WMO today, by email through EDIS** (confirmed by the owner on 22
December 2026). So WMO keeps getting every hour while eRegister's sending is off, and sending
can be turned off before the run. ADR-0032 says something else: SURFACE does not publish 78958
on WIS2. Both are true.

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
  eRegister. The EDIS email goes on, so WMO gets every hour once (#4228).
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
| EDIS sender (whoever sends the hourly SYNOP by EDIS email today; the GMS lead says who that is) | Sends every hour as today during the run, stops at the agreed hour (section 5), starts again on a rollback (section 7) |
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
| 6 | Settle with GMS the two questions of section 5, step 1: is WIS2 alone enough, and does a CMO platform publish 78958 | 18 January |

The plan's section 1 is ticked, except section 1.2, which is needed before cutover only.
Everything here is done before 20:00 on Sunday 3 January, the run's first hour. In addition,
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
  Users, Manage roles and access), never a borrowed one. Take a role that you only needed for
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

1. **Switch still off** (this check ends at the flip, section 5, step 4). Reload the hourly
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
3. **No stray sends** (at the flip this check is replaced by section 5, step 8). Two reads.
   (a) GMS Admin, WMO deliveries (`/wxproducts/hourly/deliveries`): the day shows 24 under
   "Sending off" and nothing on time or late; any on-time or late report is a fail (the EDIS
   email is the only sender).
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
5. **Comparison with the Excel sheet.** The platform runtime does this every day; GMS only
   hands over the Excel sheet, privately. **The GMS lead** does that after the 19:00 hour in
   Grenada is in it: open the month's workbook at the hourly sheet, then File, Save a Copy,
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
| 4 | `qms-metrics` `archive_completeness` is 100% in both weeks (hours with an accepted or historical SYNOP in the register). The `products_on_time` metric is **not** a criterion: it reads only eRegister `sent` WIS2 rows (`qms.py`, `deliveries.py`), and the run sends none, so it reads 0% by construction. On time is judged at cutover instead (section 5, step 6) | Weekly reading |
| 5 | No open incident for eRegister, no unresolved QC flag that points to a fault | `incident-runbook.md`, `qc-flags` |
| 6 | Cutover preconditions in section 5 are ready (wis2box up, recipients set, monitoring configured) | Section 5 checklist |
| 7 | Observers and reviewers say they are ready; the GMS lead recommends; the owner approves | Issue comments |

Fail (any one is enough):

- Any hour sent by eRegister during the run, or the switch found on.
- A difference that traces to an eRegister fault with no fix verified by a clean day.
- A missing hour that eRegister, not the observer, caused.
- A data-loss or wrong-value defect in the register.

On fail: extend the run by one week and decide again the following Monday, or stop (section
7). The paper register stays the record either way, and the EDIS email the sender. Do not turn sending on to "test" it on
production: rehearse on staging.

## 5. Cutover (after the owner's go)

Choose a quiet hour with the EDIS sender, the GMS lead and the platform runtime on hand. The
aim is that every hour goes out exactly once.

From 18 January to the cutover, sending stays off, observers keep the paper register and
eRegister, the EDIS email goes on, and so do daily checks 1 to 3. The Excel sheet is the first
to stop, on the day the GMS lead names after the go decision.

1. **Agree the first hour** that eRegister will send, in UTC. **From that same hour the EDIS
   email of the SYNOP stops**: its last one is for the hour before. Write both in the issue. The
   GMS lead tells every observer, EDIS sender, reviewer and switch holder this hour before the
   flip. The observers keep the paper register until the GMS lead says to stop, at the earliest
   when the week in step 7 ends.

   Only the SYNOP email stops. **METAR, SPECI and TAF go on through EDIS as today:** eRegister
   does not send them.

   The owner and the GMS lead settle two questions before they agree the hour:
   - **Is WIS2 alone enough?** eRegister sends a WIS2 file, and an email to
     `EREGISTER_OBS_RECIPIENTS` that is made for people to read. That email has no bulletin
     heading, so it does not replace the EDIS email. If WMO still needs the report through
     EDIS, do not stop that email before this is solved.
   - **Does a CMO platform publish 78958 on WIS2?** `gms-weather-requirements.md` (WF-7) says
     that a CMO platform converts and distributes SYNOP today. If it does so for 78958, it has
     to stop at the same hour, or WIS2 gets every hour twice. The GMS lead asks CMO.
2. **Preconditions** (plan, section 1.2): in production, `WIS2BOX_S3_ENDPOINT_URL`,
   `WIS2BOX_S3_BUCKET`, `WIS2BOX_TOPIC_HIERARCHY`, `WIS2BOX_S3_ACCESS_KEY_ID` and
   `WIS2BOX_S3_SECRET_ACCESS_KEY` set (the bucket and the topic have a default in the code:
   confirm them) and a test file reaches wis2box.
   **`WIS2BOX_CAP_TOPIC_HIERARCHY` stays unset**: it is the switch for handing CAP warnings
   to wis2box, which uses the same storage settings. Also `EREGISTER_OBS_RECIPIENTS` set,
   `EREGISTER_SEND_REQUIRE_ACCEPTED` true, worker job `send_wis2_publications` running, the
   `eregister-sends` and `wis2-sends` monitors configured. Do not switch on without them:
   every approval would then store refused sends and alert duty, and no report would go out.
3. **Close the earlier hours first.** Every hour before the agreed one is approved, from the
   run and from the days after it: check 2 shows no missing, draft or waiting hour. **After
   the flip, approving any earlier hour sends it**, also a leftover draft or an hour keyed
   late from paper.
4. **Flip**, after the hour before the agreed one is approved and before the agreed hour
   itself:
   - Just before it, the GMS lead tells the observer on duty, the reviewer and **every switch
     holder** that sending is about to go on. The observer does not approve the agreed hour
     until told that it is on. **The EDIS sender sends no SYNOP email for the agreed hour or
     any later one**, once told that sending is on. From now on, everyone asks the GMS lead before they enter,
     change or approve an earlier hour (step 5).
   - A switch holder, on the GMS lead's word: **Turn sending on** on the Sending card in GMS
     Admin. Then read `sends_enabled: true` in
     `GET /api/v1/eregister/stations/78958/settings`. The setting is the proof, not the card.
   - The GMS lead tells the same people at once that sending is on and stays on. Daily check 1
     ends here: a switch holder who has not heard would see no banner and turn sending off.
5. **Do not send any hour before the agreed one.** The EDIS email already reported it, and
   WMO would get a duplicate. Nothing in eRegister stops this yet (section 9, item 6). So after
   the flip, for any earlier hour: never press publish, email or Recover, and do not key,
   approve, correct or reopen one before the GMS lead has settled it with the platform runtime.
6. **Watch the first three hours.** For each: accepted, then
   `GET /observations/{id}/sends` shows WIS2 `sent` within 30 minutes and email `sent`, and
   `wmo-deliveries` counts the hour on time (this is where on time is first measurable).
   Platform runtime confirms the file is on wis2box, and the EDIS sender confirms that no SYNOP
   email went out for these hours.
   **If the agreed hour was approved before the flip,** eRegister did not send it. Do not send it
   by hand or with Recover: the send buttons on the hourly register save what the form holds
   first, and that can replace the approved hour with a correction. The EDIS sender sends that
   hour by email too, on the GMS lead's word, and the next hour that is not approved yet becomes the agreed
   one. Write it in the issue, and the GMS lead tells everyone from step 4.
7. **Declare** the cutover in the issue once three hours are clean. The paper register stays
   as the fallback for at least one more week (recorded, not sent), then the owner and the GMS
   lead decide what happens to it.
8. **Look for an earlier hour that went out twice**, on the day after the flip and then every day
   for a week. The reviewer opens GMS Admin, WMO deliveries (`/wxproducts/hourly/deliveries`),
   which shows 30 days. Before the flip day no day has a report on time or late, and the flip day
   has none more than its hours from the agreed one on. If one is there, tell the platform
   runtime and the GMS lead, and do not correct or resend that hour before they answer.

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

**During the run.** The paper register and the Excel sheet stay the record and the EDIS email
the sender. Either stop entering in eRegister, or continue record-only. Nothing has to be
undone elsewhere.

If eRegister sent an hour by mistake:

1. **A switch holder turns sending off at once** and reads `sends_enabled: false`. While it is
   on, every approval and every correction sends another report.
2. Do not resend or delete the hour. Tell the GMS lead and the owner the same day, and write
   the cause in the issue.
3. If its values were wrong, correct them in eRegister only after sending is off. That is
   then recorded only: **the GMS lead has the correction sent by EDIS email.** The same holds
   for any wrong report during the run.

**After cutover.**

1. The GMS lead calls it. A switch holder turns sending off and reads `sends_enabled: false`.
   Approvals stop queuing sends at once, and files and emails still waiting are cancelled. If
   turning off ends in an error, they may not be: follow section 6. A file whose transfer has
   already started still goes out, and a sent file cannot be unsent.
2. The EDIS email of the SYNOP starts again from an agreed hour (the GMS lead names it).
   **No hour before it may stay unsent.** Once that hour has passed, the reviewer first approves
   or rejects every
   open correction, then goes through every UTC hour from the cutover up to it, and lists each
   one that:
   - has no record in eRegister, or
   - has no WIS2 row with status `sent` (`GET /observations/{id}/sends`): its file was
     cancelled, or it was approved with sending off and has no row at all, or
   - was corrected, and the latest correction has no `sent` row.

   The deliveries page is no proof: such an hour may show as "Sending off" or as missing. The
   platform runtime checks wis2box for each. A correction has the same file name as the
   original, so a file there does not prove that the correction arrived. Take an hour off the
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

## 8. Communications

| When | Who tells | Whom | What | Channel |
| --- | --- | --- | --- | --- |
| By Wednesday 23 December | GMS lead | Observers, reviewers | The notice below | Staff notice and the observer guide |
| Training sessions (before 4 January) | Platform runtime with the duty forecaster | Observers | Walkthrough on staging, using the observers' guide | Session on staging |
| Sunday 3 January | Platform runtime | GMS lead, owner | Prerequisites ticked, switch confirmed off | Issue comment |
| Sunday 3 January, before 20:00 in Grenada | GMS lead | All observers | The run starts with the 20:00 hour; the paper register, the Excel sheet and the EDIS email go on as today | Staff notice |
| Daily | Reviewer | GMS lead | Log of checks, only on a fail | Issue comment |
| Weekly (Sunday evening) | Reviewer | GMS lead, owner | Weekly table and recommendation | Issue comment |
| Monday 18 January | GMS lead | Owner | Go or no-go recommendation against section 4 | Issue comment |
| After the go decision | GMS lead | Observers, platform runtime | The day the Excel sheet stops. The paper register goes on | Staff notice |
| Before the cutover hour | GMS lead | Observers, EDIS sender, reviewers, switch holders | The first hour eRegister sends, and that the SYNOP email through EDIS stops with that hour (METAR, SPECI and TAF go on). Approve every hour as soon as it is observed | Staff notice |
| At the flip | GMS lead | Observer on duty, EDIS sender, reviewers, switch holders | Sending is on and stays on, so check 1 ends and no more SYNOP email goes through EDIS. Ask before entering or changing an earlier hour | In person or by phone, then staff notice |
| Cutover hour | Platform runtime | GMS lead, reviewers, switch holders, EDIS sender, wis2box operator | Switch flipped, first hour reference | Issue comment, plus a call at the first hour |
| Any rollback | GMS lead | Owner, observers, reviewers, switch holders, platform runtime, EDIS sender | Reason, first hour of the EDIS email again | Same day, issue comment and staff notice |
| After declaring | GMS lead | Observers | eRegister is the one that sends; keep the paper register until the GMS lead says to stop | Staff notice |

Messages about WMO or other external parties go through the GMS lead; Barrels does not
contact them.

### The observers' notice (to go out by 23 December)

> **Hourly observations: also in the new eRegister from Sunday 3 January, 20:00**
>
> From 20:00 on Sunday 3 January, Grenada time, you also record every hourly observation at
> Maurice Bishop International Airport (station 78958) in the new eRegister in GMS Admin.
> **Everything you do now goes on unchanged:** the paper register, the Excel sheet and the email
> through EDIS. The new eRegister is the only addition.
>
> - **First hour:** 20:00 on Sunday 3 January, Grenada time (00:00 UTC on Monday 4 January).
>   The new eRegister counts days in UTC, so the first day starts on Sunday evening.
> - **The two weeks that are checked** end with the 19:00 observation on Sunday 17 January,
>   Grenada time (23:00 UTC).
> - **Do not stop there.** Keep all of it going, every hour. Your GMS lead will tell you when the
>   Excel sheet may stop, and which is the first hour that the new eRegister sends itself. From
>   that hour on, no SYNOP goes through EDIS any more; METAR, SPECI and TAF still do. Keep the
>   paper register until your GMS lead says to stop.
>
> How to do it:
>
> - Every hour counts, day and night. Press **Save and approve** for each one as soon as
>   you have observed it: a draft does not count.
> - The paper register stays the official record. If the new eRegister does not work, go on with
>   the paper register, the Excel sheet and the email as now, and tell your GMS lead.
> - Until your GMS lead says that sending is on, the new eRegister sends nothing out. Do not
>   press its send buttons or Recover.
> - If you miss an hour in the new eRegister, enter it as soon as you can and tell your GMS lead.
> - Once your GMS lead says that sending is on, ask them before you enter or change any earlier
>   hour, and never press a send button for one. It would send a second report.
> - Before the first hour, sign in once with your own account and come to a practice session.
>   Your GMS lead will give you the times. Practise only in that session, not in the real
>   eRegister.
> - If you cannot sign in, call your GMS lead. Go on with the paper register, the Excel sheet and
>   the email meanwhile, and do not use someone else's account.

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
| 6 | An hour from before the cutover can be sent once sending is on again: by publish, email or Recover, by a correction, or because it is approved only then (a leftover draft, or an hour keyed late) | **Open (#3041).** To be closed before sending goes on. Until then section 5, steps 3 and 5 are the only guard |
| 7 | The hourly register says "sending is on" when it could not read the switch | Closed in the code (#3041): the page and the card say that the switch could not be read, and it can then be turned off but not on. Check 1 and the flip still read the setting itself |

## 10. Items outside the code

| Item | Issue |
| --- | --- |
| Per-station sending switch (PR #4261) and send refusal | #4228 |
| Comparison script (PR #4259) | #4227 |
| Observers' guide | #4226 |
| Production send monitoring configuration | #645 |
| Weather stack and wis2box on the home server | #4083 |
