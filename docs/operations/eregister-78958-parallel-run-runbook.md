# Station 78958 parallel run and cutover: operating runbook

**Status:** Draft runbook for the run from Monday 4 January 2027
**Owner:** GMS (operational content); maintained by Barrels Grenada
**Last updated:** 2026-12-17
**Issue:** #3041 (decision on what is transmitted: #4228)

**Depends on PR #4261 (open when this was written).** The `sends_enabled` setting, its
read in `GET /api/v1/eregister/stations/78958/settings`, the
`PUT /api/v1/eregister/stations/78958/sending` route and the key
`eregister.stations.sending` are not on `dev` until #4261 merges. Every switch step
below (sections 2, 3, 5, 6, 7) needs it; confirm it is deployed to staging and
production before the rehearsal.

This is the day-by-day companion to the plan in `eregister-78958-cutover.md`
(prerequisites, roles, rollback outline, sign-off). It covers the daily checks, the
pass and fail criteria, how sending is switched, the rollback and who is told what. It
names roles only, never people, because the repository is public.

Related pages: the observers' guide `eregister-observer-quick-guide.md`, the hour-by-hour
comparison `eregister-parallel-run-comparison.md` (script
`apps/api/fastapi/scripts/compare_parallel_run.py`, issue #4227, PR #4259), and
`eregister-wmo-conformance.md`.

Decisions this runbook relies on:

- The run starts **Monday 4 January 2027**; the go decision is **Monday 18 January**,
  after two clean weeks (plan, section 4.2).
- During the run approved hours are **recorded only**: no WIS2 file and no email from
  eRegister. The existing route keeps reporting, so WMO gets no duplicates (#4228).
- Sending is a per-station switch, `sends_enabled`, on by default (PR #4261). It is
  turned off for 78958 before the run and on at cutover.
- Observers are trained in sessions on staging, before 4 January.

## 1. Roles used here

| Role | Does |
| --- | --- |
| Platform runtime (Barrels) | Deploys, checks the worker and the API, flips the switch on the GMS lead's word, keeps the daily record of the checks |
| Switch holder | Any account with `eregister.stations.sending` (granted with `eregister-qc`). Two people hold it, so the flip never waits for one person |
| Reviewer (duty or senior forecaster, `eregister-qc`) | Runs the daily checks in section 3 and logs differences |
| Observers (`eregister-observer`) | Enter and approve each hour as in the observers' guide |
| GMS lead | Weekly review, calls rollback, recommends go or no-go |
| Owner | Approves the go decision and the cutover hour |

## 2. Before the first hour (Saturday 2 to Sunday 3 January)

All of the plan's section 1 is ticked. In addition, with the evidence kept in the issue:

1. Read the switch: `GET /api/v1/eregister/stations/78958/settings`. It returns
   `sends_enabled`. Expect `true` (the default).
2. A switch holder sets it off: `PUT /api/v1/eregister/stations/78958/sending` with
   `{"enabled": false}`. The key is `eregister.stations.sending`; the change is audited
   (entity `eregister_station_settings`). Read the settings again and confirm `false`.
3. Prove it on staging first (Wednesday 30 December rehearsal): approve a test hour with
   the switch off and check that no send row of any kind appears (`GET /observations/{id}/sends`:
   neither WIS2 nor email) and no file reaches the staging sink. Then press publish and
   email by hand and check both refusals.
4. Confirm the missing-hour alert flag decision (plan, section 4.3) and that the observers
   know approval does not send anything.

The switch is a database setting, not an environment value: it changes with no deploy,
and a restart does not reset it.

## 3. Daily checks (run by the reviewer, each UTC day, after 00:30 UTC for the day before)

Log each check as pass or fail with the date. A fail needs a reason in the log.

1. **Switch still off.** `GET /api/v1/eregister/stations/78958/settings` shows
   `sends_enabled: false`. If it is `true`, stop: tell the platform runtime at once,
   because an approval may have queued a send. Check `GET /observations/{id}/sends` for the
   day's hours and follow section 7 if anything went out.
2. **Every hour accepted.** `GET /api/v1/eregister/org/missing-hours` for the UTC day: every
   hour shows status `recorded` **and** `observation_state: accepted`. Status `recorded`
   alone is not proof: the view also counts `draft` and `qc_pending` hours as recorded
   (`missing_hours.LIVE_STATES`), and an hour with no record at all is `missing`. An hour
   that is `missing`, `draft` or `qc_pending` is chased with the observer on duty the same
   day; it fails the check until accepted.
3. **No stray sends.** Two reads. (a) `GET /api/v1/eregister/wmo-deliveries` for the day:
   it counts only `sent` WIS2 rows per UTC day, so with the switch off the day shows no
   on-time or late reports (expected, not a failure); any sent count above zero is a fail
   (the old route is the only sender). (b) `wmo-deliveries` never shows queued or failed
   rows, so for each of the day's 24 hours also open `GET /observations/{id}/sends` and
   confirm there is no WIS2 or email row in any status (`queued`, `retrying`, `sent`,
   `failed`). A row in any status is a fail and follows check 1.
4. **Review of the day.** `POST /observations/review-day` (reviewer is not the accepting
   observer). The `date` is a **Grenada local day** (UTC-4), not a UTC day: it reviews
   04:00 UTC of that date up to, not including, 04:00 UTC of the next date. Run it after
   04:30 UTC for the local day just ended, and note that it covers hours 00 to 03 UTC of
   the following UTC day, so one local day never lines up with the UTC day of checks 2, 3
   and 5. Open `GET /org/qc-flags` and the AWC cross-check
   (`GET /awc-crosscheck`); both are advisory. Note anything an observer should be
   coached on.
5. **Comparison with the old record.** Run the compare script of
   `eregister-parallel-run-comparison.md` for the day:
   1. Keep the old sheet (CSV) and the export outside the repository.
   2. Export accepted hours: `GET /api/v1/eregister/export?station_id=78958&format=json&start=<day>T00:00:00Z&end=<next day>T00:00:00Z`
      (UTC dates), saved as a `.json` file.
   3. From `apps/api/fastapi`, on the host:
      `uv run --frozen --package fast-back python scripts/compare_parallel_run.py --old <sheet.csv> --export <export.json> --report <differences.csv> --start <day>T00:00:00Z --end <next day>T00:00:00Z`
   4. Exit status 0 is a pass. Status 1 lists each difference as a line with hour, element,
      both values and the reason; explain every line (data entry, or an eRegister fault).
      Status 2 is a file problem: fix and rerun, do not skip the day.
6. **Platform health.** The platform runtime confirms the API answers, the worker is
   running and the flag sweep `eregister-observation-alerts` fired for any missing hour.

Sunday evenings the reviewer posts the week's table (day, checks 1 to 5, differences,
explanations) in the issue. Monday 11 and Monday 18 January the GMS lead also reads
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
| 4 | `qms-metrics` `archive_completeness` is 100% in both weeks (hours with an accepted or historical SYNOP in the register). The `products_on_time` metric is **not** a criterion: it reads only eRegister `sent` WIS2 rows (`qms.py`, `deliveries.py`), and the run sends none, so it reads 0% by construction. On time is judged at cutover instead (section 5, step 5) | Weekly reading |
| 5 | No open incident for eRegister, no unresolved QC flag that points to a fault | `incident-runbook.md`, `qc-flags` |
| 6 | Cutover preconditions in section 5 are ready (wis2box up, recipients set, monitoring configured) | Section 5 checklist |
| 7 | Observers and reviewers say they are ready; the GMS lead recommends; the owner approves | Issue comments |

Fail (any one is enough):

- Any hour sent by eRegister during the run, or the switch found on.
- A difference that traces to an eRegister fault with no fix verified by a clean day.
- A missing hour that eRegister, not the observer, caused.
- A data-loss or wrong-value defect in the register.

On fail: extend the run by one week and decide again the following Monday, or stop (section
7). The old method stays the record either way. Do not turn sending on to "test" it on
production: rehearse on staging.

## 5. Cutover (after the owner's go)

Choose a quiet hour with the old route's owner, the GMS lead and the platform runtime on
hand. The aim is that exactly one system sends each hour.

1. **Agree the first hour** that eRegister will send, in UTC, and the same hour the old
   route stops sending for 78958. Write both in the issue.
2. **Preconditions** (plan, section 1.2): production `WIS2BOX_*` set and a test file reaches
   wis2box, `EREGISTER_OBS_RECIPIENTS` set, `EREGISTER_SEND_REQUIRE_ACCEPTED` true, worker
   job `send_wis2_publications` running, the `eregister-sends` and `wis2-sends` monitors
   configured.
3. **Flip.** A switch holder, on the GMS lead's word, before the agreed hour is approved:
   `PUT /api/v1/eregister/stations/78958/sending` with `{"enabled": true}`. Read the
   settings and confirm `sends_enabled: true`.
4. **Do not send the run's hours.** Hours approved while sending was off stay recorded
   only: the old route already reported them. Never press publish on them; WIS2 files are
   never repeated (ADR-0032) and WMO would get duplicates.
5. **Watch the first three hours.** For each: accepted, then `GET /observations/{id}/sends`
   shows WIS2 `sent` within 30 minutes and email `sent`, and `wmo-deliveries` counts the hour
   on time (this is where on time is first measurable). Platform runtime confirms the file is on wis2box and the old route sent nothing
   for these hours.
6. **Declare** the cutover in the issue once three hours are clean. The old method stays
   as fallback for one more week (paper record only, not sent), then the owner and GMS lead
   decide what happens to it.

## 6. Who flips `sends_enabled`, and how

| Step | Who | Call |
| --- | --- | --- |
| Off, before 4 January | Switch holder, asked by the platform runtime | `PUT /api/v1/eregister/stations/78958/sending` `{"enabled": false}` |
| Read | Anyone with settings access | `GET /api/v1/eregister/stations/78958/settings` (`sends_enabled`) |
| On, at cutover | Switch holder, on the GMS lead's word after the owner's go | same route, `{"enabled": true}` |
| Off again, rollback | Switch holder, on the GMS lead's word, at any hour | same route, `{"enabled": false}` |

The route is API-only today (no GMS Admin button, see section 9). Use an authenticated
session through the API documentation page or the generated client; never share a login.
Every change records the person, the time and the before and after values in the audit
trail, and each refused WIS2 send is audited (entity `eregister_send_refused`).

## 7. Rollback

Two kinds, as the plan says: the run is a decision, not a repair.

**During the run.** Observers keep the old method as the record. Either stop entering in
eRegister, or continue record-only. Nothing is undone in the old system. If an hour was
sent by mistake: do not resend or delete; send a correction through `.../correct`, tell the
GMS lead and the owner the same day, and write the cause in the issue.

**After cutover.**

1. The GMS lead calls it. Switch holder sets `{"enabled": false}`; confirm with a read.
   Approvals stop queuing sends at once. Hours already queued continue unless refused; a
   sent file cannot be unsent.
2. Old route resumes for 78958 from an agreed hour (the GMS lead names it), so no hour is
   unsent.
3. Hours entered in eRegister while the old route was down are checked with the comparison
   script, and any hour that was not sent by either route is raised with the GMS lead.
4. Wrong data is rejected (`.../reject`), never deleted.
5. Record the reason in #3041 and fix before trying again; a second attempt restarts the
   14-day clock unless the owner agrees otherwise.

## 8. Communications

| When | Who tells | Whom | What | Channel |
| --- | --- | --- | --- | --- |
| By Wednesday 23 December | GMS lead | Observers, reviewers | Run dates, shifts, staging training session times, that approving does not send during the run | Staff notice and the observer guide |
| Training sessions (before 4 January) | Platform runtime with the duty forecaster | Observers | Walkthrough on staging, using the observers' guide | Session on staging |
| Sunday 3 January | Platform runtime | GMS lead, owner | Prerequisites ticked, switch confirmed off | Issue comment |
| Monday 4 January | GMS lead | All observers | Run has started; old method remains the record | Staff notice |
| Daily | Reviewer | GMS lead | Log of checks, only on a fail | Issue comment |
| Weekly (Sunday evening) | Reviewer | GMS lead, owner | Weekly table and recommendation | Issue comment |
| Monday 18 January | GMS lead | Owner | Go or no-go recommendation against section 4 | Issue comment |
| Cutover hour | Platform runtime | GMS lead, old-route operators, wis2box operator | Switch flipped, first hour reference | Issue comment, plus a call at the first hour |
| Any rollback | GMS lead | Owner, observers, old-route operators | Reason, hour the old route resumes | Same day, issue comment and staff notice |
| After declaring | GMS lead | Observers | eRegister is the only method; paper record is fallback only | Staff notice |

Messages about WMO or other external parties go through the GMS lead; Barrels does not
contact them.

## 9. Small code gaps found (listed, not built)

These block or weaken the plan. Each needs its own issue linked to #3041.

1. **Email on approval and by hand.** Checked against the branch of #4261
   (`feat/4228-eregister-send-switch`, head `131599fc`): with the switch off, `accept`
   records the hour and does not call `sends.dispatch_after_acceptance`, so approval queues
   neither the WIS2 file nor the email; and `sends.queue_email` and `sends.queue_wis2`
   refuse hand sends (409, audited as `eregister_send_refused`). So the email queued on
   approval is gated while the switch is off. This holds only once #4261 merges as it
   stands; on `dev` today approval still queues both. Confirm on the staging rehearsal, and
   until #4261 is deployed senders do not press "Email observation".
2. **No GMS Admin control.** The switch is API-only; the flip needs an authenticated call.
   The GMS Admin switch is tracked in #4288.
3. **Cutover doc step 3 wording.** #4261 edits the plan's section 3, step 3 and says hand
   sends still work; the decision of 17 December (#4228) is that WIS2 hand sends are
   refused. Reconcile on merge.
4. **Delivery views and monitors with the switch off.** Unsent hours will look undelivered
   in `wmo-deliveries` and may trip the `wis2-sends` freshness window. Not checked on a
   running stack; confirm on the staging rehearsal and mute or annotate the monitor for the
   run if it alarms. A "sending off" delivery status is tracked in #4288.
5. **Comparison is manual.** The old sheet and the export are saved by hand each day; the
   script reads files only. Acceptable for 14 days; a pull from the API would remove the
   export step.
6. **Hours approved with the switch off are not marked as "deliberately unsent".** The
   missing-hours and delivery views cannot tell record-only from failed, so the reviewer
   applies check 3 by judgement until the status in #4288 exists.

## 10. Items outside the code

| Item | Issue |
| --- | --- |
| Per-station sending switch (PR #4261) and send refusal | #4228 |
| Comparison script (PR #4259) | #4227 |
| Observers' guide | #4226 |
| Production send monitoring configuration | #645 |
| Weather stack and wis2box on the home server | #4083 |
| Missing-hour recovery | #1309, #4281 |
| COR in BUFR and CSV | #4107 |
