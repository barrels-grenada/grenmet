# Station 78958 parallel run and cutover: operating runbook

**Status:** Draft runbook for the run from Friday 1 January 2027, 00 UTC (Thursday 31 December 2026,
20:00 in Grenada). What it says about the cutover is an earlier draft (section 5)
**Owner:** GMS (operational content); maintained by Barrels Grenada
**Last updated:** 2026-12-26
**Issue:** #3041 (decision on what is transmitted: #4228)

**When the run starts and ends.** The checks count UTC days, and Grenada is four hours behind
UTC, so the run starts on Thursday evening, New Year's Eve, not on Friday morning:

| | Grenada time | UTC |
| --- | --- | --- |
| First hour of the run | **20:00, Thursday 31 December 2026** | 00:00, Friday 1 January 2027 |
| Last hour of the run | 19:00, Sunday 17 January 2027 | 23:00, Sunday 17 January |

If recording in eRegister starts only on Friday morning, 1 January fails checks 2 and 5.

**The three records, and the present routes to WMO.** 78958 has three records during the run, and this
page calls them by these names:

| Name here | What it is | During the run | After the last hour of the run |
| --- | --- | --- | --- |
| **Paper register** | The manual register, filled in by hand | As today. It settles any difference between the other two | Goes on. It stops last |
| **Excel sheet** | The eRegister in Excel: the month's workbook with one row per hour (the CL1 sheet) | As today. eRegister is compared with it, day by day | Goes on. It never stops before the EDIS email |
| **eRegister** | The new one, in GMS Admin (`/wxproducts/hourly`) | The only addition. It records; it sends nothing to WMO | Goes on. It sends nothing to WMO until the GMS lead says that sending is on |

The **present routes** of the hourly SYNOP report to WMO are the **EDIS email** and **the present WIS2
route**. They go on unchanged during the run, and eRegister must send nothing to WMO, so that no hour
goes out twice because of it.

**One rule for stopping a record or a route:** the owner and the GMS lead decide it together, and the
GMS lead gives the word, **in writing**, with the first hour in UTC and in Grenada time, each with its
date. The word is logged. For the email it is:
**"Stop the email from hour X UTC on [date] (Y in Grenada on [date])."**
Hour X is the first hour that is **not** sent. An example of the form, not a planned date: from
02:00 UTC on Tuesday 2 February, which is 22:00 on Monday 1 February in Grenada; the 21:00 hour in
Grenada is the last one that is sent. Without that word in writing, everything goes on.

**The word is confirmed by a call.** Before anybody stops, starts or approves something, or sends a
corrected report, on the GMS lead's word, they call the GMS lead on the number they already have, never
one from the message, and hear it confirmed. No confirmation: everything goes on, and a held draft
stays a draft. **Turning eRegister's sending off never waits for a call.**

**One rule for corrections during the run:** a correction in eRegister does not reach WMO. If a report
that has gone out was wrong, **whoever sent it sends the corrected report** on their own route, the way
they do today, and tells the GMS lead, who makes sure that every other route the wrong one used is
corrected too. **If that person is off duty, or the mistake is found later, whoever finds it calls the
GMS lead at once, at night too, and the GMS lead has the corrected report sent.** If the GMS lead does
not answer, leave a message with the hour and the right values, and keep trying. So when eRegister shows a mistake after the report has gone out, check the
report that was sent. The same mistake is corrected in the paper register and the Excel sheet too.

**The public weather pages show an hour of eRegister once it is approved,** whether sending is on or
off. So observers enter only real values, and correct a wrong one and approve the correction at once:
until then the pages can still show the wrong values.

**After the last hour, observers go on with all of it,** every hour, until that word comes. The 17
days are what is judged; the change itself gets a plan of its own, which is not written yet.

The sending switch (#4261) and its control in GMS Admin (#4319) are in release v1.28.0.

**The present routes carry every hour of the run,** so eRegister's sending has to be off for it.
ADR-0032 is about SURFACE and WIS2; it does not speak about the present routes.

This is the day-by-day companion to the plan in `eregister-78958-cutover.md`
(prerequisites, roles, rollback outline, sign-off). It covers the daily checks, the
pass and fail criteria, how sending is switched, the rollback and who is told what. It
names roles only, never people, because the repository is public.

Related pages: the observers' guide `eregister-observer-quick-guide.md`, the hour-by-hour
comparison `eregister-parallel-run-comparison.md` (script
`apps/api/fastapi/scripts/compare_parallel_run.py`, issue #4227, PR #4259), and
`eregister-wmo-conformance.md`.

Decisions this runbook relies on:

- The run starts **Friday 1 January 2027, 00 UTC** (moved from 4 January by the owner, 24 Dec 2026);
  the go decision is **Monday 18 January**, after 17 clean days (plan, section 4.2).
- During the run approved hours are **recorded only**: no WIS2 file and no email from
  eRegister. The present routes go on, so WMO gets every hour as today (#4228).
- Sending is a per-station switch, `sends_enabled` (PR #4261). It has to be off for 78958 during
  the run, and it goes on only when the plan for the change says so.
- With sending off, approving an hour attempts no send, so the WIS2 and email settings play no
  part in the run. They belong to the plan for the change.
- Observers are trained in sessions on staging, before 20:00 on 31 December.

## 1. Roles used here

| Role | Does |
| --- | --- |
| Platform runtime (Barrels) | Deploys, checks the worker and the API, asks a switch holder for the flip on the GMS lead's word, does the whole comparison with the Excel sheet (check 5), keeps the one private log of the checks |
| Switch holder | Any account with `eregister.stations.sending` (granted with `eregister-qc`). Two people hold it, so the flip never waits for one person. The GMS lead agrees with them who can be reached at night during the run |
| Reviewer (duty or senior forecaster, `eregister-qc`) | Does daily checks 1 and 3, reviews the day (check 4), explains each difference of check 5 and sends the results to the platform runtime |
| Observers (`eregister-observer`) | Keep the paper register and the Excel sheet as today. Once the present report has gone, enter and approve the hour in eRegister as in the observers' guide |
| EDIS sender (whoever sends the hourly SYNOP by EDIS email today; the GMS lead says who that is) | Sends every hour as today, and the corrected report when one was wrong, until the GMS lead says in writing "Stop the email from hour X UTC on [date] (Y in Grenada on [date])" and confirms it by a call. Tells the GMS lead once a day whether every report went out (check 7) |
| Whoever handles the present WIS2 route | Goes on as today, until the GMS lead gives the word in writing and confirms it by a call |
| GMS lead (`gms-lead`) | Does daily check 2 and the QC flags of check 4; asks the question of check 7; hands the platform runtime the Excel sheet for check 5; gives the word when a present record or route stops, once the owner has decided it with them; weekly review, calls rollback, recommends go or no-go |
| Owner | Approves the go decision; decides with the GMS lead when a present record or route stops |

**A GMS lead does two of the daily checks, asks the question of check 7 and hands over the Excel
sheet for check 5.** Missing hours (check 2) needs `eregister.missing_hours.read` and the QC flags (check 4)
`eregister.qc_limits.read`. Only the `gms-lead` role holds these, and no role is widened for
the run, so a GMS lead must be available every day of it. **The owner confirms this by
30 December, the holiday on 1 January included.** The export of check 5 needs `eregister.observations.export`, also a `gms-lead`
key: if the platform runtime has no account with it, the GMS lead saves the export too.

**Nobody at GMS needs the repository or a script.**

## 2. Before the first hour (to Thursday 31 December, 20:00)

**The owner's steps.** Nobody else does or decides these:

| # | Step | By |
| --- | --- | --- |
| 1 | Confirm the present routes of 78958 (top of this page) | Before the run |
| 2 | Make sure that sending is off for 78958 before the first hour; the evidence is kept privately (steps 1 and 2 below) | Before 20:00 on 31 December, better days earlier |
| 3 | Confirm that a GMS lead does checks 2 and 4 (QC flags), asks the question of check 7 and hands over the Excel sheet (check 5) every day of the run (section 1) | 30 December |
| 4 | Decide whether to enable missing-hour alerts during the run or at cutover. If preparing the flag early, create it disabled (plan, section 4.3). | 30 December |
| 5 | The settings for sending (plan, section 1.2) | They belong to the plan for the change: nobody touches them for the run |

The plan's section 1 is ticked, except section 1.2, which belongs to the plan for the change.
Everything here except row 5 is done before 20:00 on Thursday 31 December, the run's first hour.
In addition, with the evidence kept privately between the platform runtime, the GMS lead and the
owner. The issue is public, so it says only "prerequisites ticked", never the state of the switch:

1. Read the switch: in GMS Admin open the hourly register (`/wxproducts/hourly`). The
   **Sending** card says whether sending is on or off. The card shows only to switch
   holders.
2. If it does not say "off", a switch holder presses **Turn sending off** and confirms. The key is
   `eregister.stations.sending`; the change is audited (entity
   `eregister_station_settings`). Reload the page: the card says "off" and a yellow banner
   says that sending is switched off.
   Do it early: the daily send monitor counts a refused send for seven days (#2789, #2791), so
   one from before this step would still show in the first days of the run.
3. Prove it on staging first (Wednesday 30 December rehearsal). Have the switch holder
   confirm that the staging **Sending** card says "off". Have the observer approve a
   recent invented hour outside the whole-day test below and confirm that
   `GET /observations/{id}/sends` has no WIS2 or email rows.
   Use a named staging `eregister-sender` or `eregister-qc` account for the manual checks.
   Before each action, have the switch holder reload the card and confirm "off".
   Use **Send last obs** (WIS2) and **Email observation** in turn for the same test
   observation ID. Each request must return HTTP 409 and say that sending is switched
   off. Confirm that the send log is still empty. Stop on any other result and record
   the failure privately.
4. Confirm the missing-hour alert flag decision (plan, section 4.3) and that the observers
   know that approval sends nothing to WMO, and that the public weather pages show what they approve.

The switch is a database setting, not an environment value: it changes with no deploy,
and a restart does not reset it. A restore of the register's database can: do check 1 (section 3)
after one, before anybody approves an hour.

**A whole day on staging with one command.** It does the first half of step 3 for a full day:
it records and approves 24 made-up hours for a past UTC day, as an observer does, and then does
daily checks 1 to 3 and the export of check 5 (section 3), one line each: PASS or FAIL.
Check 5 verifies that each saved hour is exported as an accepted SYNOP for station 78958.
Pressing publish and email by hand and seeing both refused stays a step for a person.

Run it in bash from `apps/api/fastapi`, from 00:30 UTC after the chosen day, with that day in
place of the date. Run `uv sync --frozen --package fast-back` once before, so that nothing is
installed while the account is in use. Use your own named staging account with an enrolled
authenticator app. Enter a fresh six-digit code when prompted. `gms-lead` includes an elevated
permission, so password-only sign-in cannot run the rehearsal when
[privileged multi-factor authentication](privileged-mfa.md) is enforced.

```bash
(
  read -rp "Email: " REHEARSAL_EMAIL || exit 2
  IFS= read -rsp "Password: " REHEARSAL_PASSWORD || exit 2
  echo
  IFS= read -rsp "Authenticator code: " REHEARSAL_CODE || exit 2
  echo
  if [[ ! $REHEARSAL_CODE =~ ^[0-9]{6}$ ]]; then
    echo "Enter a fresh six-digit code from your authenticator app." >&2
    exit 2
  fi
  export REHEARSAL_EMAIL REHEARSAL_PASSWORD REHEARSAL_CODE
  uv run --frozen --package fast-back python scripts/rehearse_observation_day.py --day 2026-12-29
)
```

- **Sending has to be off on staging before the chosen day begins** (20:00 in Grenada the
  evening before). The staging switch holder (`eregister-qc`) confirms from the switch
  record that it stayed off from before the first hour, then keeps it off through the
  rehearsal. The script checks that it is off now and that the delivery figures show 24
  `sending_off` hours. That figure can include an hour in which the off period overlaps
  the first 30 minutes, so it does not replace the switch holder's confirmation.
- It only talks to staging. It also refuses to start while sending is on, or when the day
  already holds an hour, also a rejected one. The missing-hours page must list each of
  the chosen day's 24 UTC hours once, before any save and again in check 2.
- Use your own staging account with `eregister-observer` and `gms-lead` (GMS Admin on staging,
  Users, Manage roles and access), never a borrowed one and never a superuser account. Take a role
  that you only needed for this away again afterwards. Never put the password in a file here.
- **The hours stay in staging's register as approved reports of the real station.** Never
  publish, email, recover, correct or approve one afterwards. Before anybody turns sending on there,
  they confirm where it would send. Staging's public weather pages show these hours too,
  and its export does not mark them as made up: never use it for check 5. Use a new day each
  time, and one that the observers do not practise on.
- Exit status: 0 every check passed, 1 a check failed or the run stopped part way, 2 it refused
  to start and recorded nothing. **After a FAIL in check 1 or 3, or a run that stopped, stay on
  staging:** make sure that sending is off there (a switch holder on staging can turn it off),
  look at the sends of that day's hours there and reject a leftover draft. **Change nothing in
  production:** sections 6 and 7 are about the real run, not about this rehearsal.

## 3. Daily checks (each UTC day, after 00:30 UTC for the day before)

The reviewer does them, except check 2, the QC flags of check 4 and check 7, which a GMS lead does,
and checks 5 and 6, which the platform runtime does (section 1). 00:30 UTC is 20:30 in
Grenada on the day itself.

Each person sends the result of their check to the platform runtime, which keeps **the one private
log**: pass or fail with the date, and the reason for a fail. Only the week's table goes into the
issue. **Checks 1 to 3 and check 7 go on every day after
17 January too,** until the plan for the change replaces them.

1. **Switch still off** (until the GMS lead says that sending goes on). Reload the hourly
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
   **Observers look for the same banner before they start an hour.** If one calls because it is
   missing, the GMS lead has a switch holder do this check at once, also at night. Until `false` is
   read, that hour stays a draft. The switch holder reads the setting once more just before the GMS
   lead says that the draft may be approved. The observer hears it in a call that the observer makes.
2. **Every hour accepted.** GMS Admin, Missing hours (`/wxproducts/hourly/missing`), for the
   UTC day: every hour reads "Recorded, not sent (accepted)". In the API
   (`GET /api/v1/eregister/org/missing-hours`) that is status `recorded` **and**
   `observation_state: accepted`. Do not press Recover during the run: it is for hours
   that must be sent, and it is refused while sending is off. Status `recorded`
   alone is not proof: the view also counts `draft` and `qc_pending` hours as recorded
   (`missing_hours.LIVE_STATES`), and an hour with no record at all is `missing`. An hour
   that is `missing`, `draft` or `qc_pending` is chased with the observer on duty the same
   day; it fails the check until accepted.
3. **No stray sends** (until the GMS lead says that sending goes on). Two reads.
   (a) GMS Admin, WMO deliveries (`/wxproducts/hourly/deliveries`): the day shows 24 under
   "Sending off" and nothing on time or late; any on-time or late report is a fail
   (eRegister sends nothing during the run).
   "Sending off" counts every unsent hour, also one that nobody recorded, so it never
   replaces check 2. (b) `wmo-deliveries` never shows queued or failed rows, so also list every
   entry of the day. Type both addresses after the address of GMS Admin, in the browser where you are
   signed in:
   `/api/v1/eregister/observations?station_id=78958&observed_from=<day>T00:00:00Z&observed_to=<next day>T00:00:00Z&limit=500`.
   Check that `total` is not higher than the number of entries listed. For **each** entry open
   `/api/v1/eregister/observations/<id>/sends` and confirm there is no WIS2 or email row
   in any status (`queued`, `sent` or `failed`). A corrected hour has more than one entry, and a send
   stays with the entry it was made for, so open the replaced one (`superseded`) as well. A row in any
   status is a fail and follows check 1.
4. **Review of the day.** `POST /observations/review-day` (reviewer is not the accepting
   observer). The `date` is a **Grenada local day** (UTC-4), not a UTC day: it reviews
   04:00 UTC of that date up to, not including, 04:00 UTC of the next date. Run it after
   04:30 UTC for the local day just ended, and note that it covers hours 00 to 03 UTC of
   the following UTC day, so one local day never lines up with the UTC day of checks 2, 3
   and 5. Review the local days from 31 December through 17 January. If the day includes
   hours outside the run, review the trial hours individually (20:00 to 23:00 on 31 December,
   and 00:00 to 19:00 on 17 January). Ask another reviewer to check any hours skipped because
   the reviewer recorded them. Reload and review changed rows. The final local review is
   available from 04:30 UTC (00:30 Grenada) on 18 January. The GMS lead reads the advisory QC
   flags (GMS Admin, `/quality-limits`).
   Note anything an observer should be coached on. The comparison with the US aviation
   weather data (`GET /awc-crosscheck`) is not a daily check: it has no page and is an
   optional read when a METAR looks wrong.
5. **Comparison with the Excel sheet.** Compare a UTC day **when the sheet for that day is
   complete**: up to and with the 19:00 hour in Grenada. If the sheet is filled in every hour, that
   is the same evening; if it is filled in later from paper, it is later. So this check may be logged
   after checks 1 to 4, but **every one of the 17 days is compared before the decision on
   18 January**. For 1 January the GMS lead hands over two sheets, December and January, because
   its first four hours (20:00 to 23:00 on 31 December in Grenada) are in the December workbook.
   **The GMS lead saves the sheet and hands it over,** privately, as soon as the day is complete
   in it: open the month's workbook at the hourly sheet, then File, Save a Copy, "CSV UTF-8
   (Comma delimited)". Save a **copy**: "Save As" turns the open workbook itself into a CSV. This
   should take about two minutes a day (an estimate, not timed yet). Hand over that CSV rather than the
   whole workbook, because it holds only the hourly sheet. If it has to be the workbook, the platform
   runtime saves the CSV from it and deletes its copy of the workbook at once. A cell is compared as
   Excel shows it. A 10.4 that is shown as 10 is compared as 10. The GMS lead also saves
   the export, but only if the platform runtime has no account that may (section 1). **The platform
   runtime does the comparison.** Where the two differ, the **paper register** says which one is
   right. If the report that went out was wrong too, call the GMS lead at once: the rule for
   corrections at the top of this page applies. What happens to the copies, and to the text in the
   remarks column, is in the comparison page, "The copies".
   Run the compare script of `eregister-parallel-run-comparison.md` for the day:
   1. Keep the Excel sheet (CSV) and the export outside the repository. The differences file
      goes to the reviewer privately; never attach any of the three to an issue or a pull
      request.
   2. Export accepted hours: `GET /api/v1/eregister/export?station_id=78958&format=json&start=<day>T00:00:00Z&end=<next day>T00:00:00Z`
      (UTC dates), saved as a `.json` file.
   3. From `apps/api/fastapi`, on the host, run:
      `uv run --frozen --package fast-back python scripts/compare_parallel_run.py --sheet <sheet.csv> --export <export.json> --report <differences.csv> --start <day>T00:00:00Z --end <next day>T00:00:00Z`
      For 1 January, follow the two ranges in [the comparison guide](eregister-parallel-run-comparison.md#steps).
      Use the same export and a separate report for each range.
   4. Exit status 0 is a pass. An ordinary day reads "Hours in both records: 24 of 24".
      On 1 January a pass requires 4 of 4 in the December sheet and 20 of 20 in January's.
      Status 1 lists each difference as a line with hour, element, both values and the
      reason, including an hour that neither record holds; explain every line (a slip in
      one of the records, or an eRegister fault). Status 2 is a problem with a file or the dates: fix
      and rerun, do not skip the day.
      Whatever the status, also read the lines marked "not counted": a rule let that value
      pass and names itself there. Raise any that looks wrong with the GMS lead.
6. **Platform health.** The platform runtime confirms the API answers and the worker is
   running. If `eregister-observation-alerts` is enabled, confirm the
   `run_gms_notification_sweeps` job reports any missing scheduled manual observation
   after its 15-minute grace period. Otherwise record that alerts are off and use
   check 2 to track missing hours.
7. **Every email report went out.** eRegister cannot see the EDIS email, so once a day the GMS lead asks
   the EDIS sender one question: **"Did the report of every hour of the UTC day go out?"** That is up to
   and with the 19:00 hour in Grenada. The sender looks through the sent messages for all 24 hours, not
   from memory. If shifts share the work, the GMS lead asks each one. An hour that nobody can confirm
   counts as not sent. If a report did not go out, the
   sender sends it the way they do today for a missed hour, never from eRegister. The GMS lead gives
   the answer to the platform runtime for the log. It is about the present route, so it does not count
   for the go decision.

Sunday evenings the reviewer posts the week's table (day, checks 2, 4 and 5, differences,
explanations) in the issue. Mark Sunday's local review pending until it is run the next morning.
The issue is public: write no names, shifts or anything else about an
observer there, only the hour, the element and the kind of cause. **The state of the switch never
goes there, and neither does a send or a report that did not go out:** the results of checks 1, 3 and 7
go to the GMS lead and the owner privately. The same holds for a report that went out wrong. If a
reason touches any of these, the table, the recommendation and the decision say only "explained"; the
reason goes to the GMS lead and the owner privately. Post the final table after the last local
review and all 17 days of comparisons.

On Monday 11 and Monday 18 January the GMS lead also reads `GET /org/qms-metrics` and
`GET /org/missing-hours` (plan, section 3, step 7). Supply `start=2027-01-01` to both, and
`station_id=78958` to `missing-hours`. Set the inclusive UTC `end` for each reading:

| Reading | `end` | Hours in range |
| --- | --- | --- |
| 11 January | `2027-01-10` | 240 |
| 18 January | `2027-01-17` | 408 |

Read `archive_completeness` in the QMS response. `products_on_time` stays at zero until sending
is on. Keep the daily missing-hours check for accepted observations.

## 4. Pass and fail criteria for cutover

Decision date: Monday 18 January 2027, after the final local review and comparisons.
**Go means that the run was good. It does not turn sending
on:** that waits for the plan for the change. Go needs all of these (they repeat plan
section 4.2 in checkable form):

| # | Criterion | Evidence |
| --- | --- | --- |
| 1 | All 17 UTC days of the run (1 to 17 January) with checks 1 to 4 passed, or every exception explained, fixed and not repeated | Daily log |
| 2 | Comparison: every difference explained; none traced to an eRegister fault; data-entry differences fall week on week | Differences reports |
| 3 | Every hour of the 17 days accepted in eRegister: each of the 408 hours has `observation_state: accepted` in `missing-hours` (a `recorded` status alone is not enough, it includes draft and qc_pending), and the alert-flag success metric holds (all hours recorded for 7 days) | `missing-hours` daily log, plus the flag metric if the flag was on |
| 4 | `qms-metrics` `archive_completeness` includes all 408 hours of 1 to 17 January UTC (hours with an accepted or historical SYNOP in the register). Judge delivery timeliness after the change, by its own plan | Dated QMS readings in section 3 |
| 5 | No open incident for eRegister, no unresolved QC flag that points to a fault | `incident-runbook.md`, `qc-flags` |
| 6 | Earlier draft, see the note at the start of section 5: not asked for on 18 January. The preconditions for sending (wis2box up, recipients set, monitoring configured) are ready before sending goes on | The plan for the change |
| 7 | Observers and reviewers say they are ready; the GMS lead recommends; the owner approves | Issue comments, without the reasons |

Fail (any one is enough):

- Any hour sent by eRegister during the run, or the switch found on.
- A difference that traces to an eRegister fault with no fix verified by a clean day.
- A missing hour that eRegister, not the observer, caused.
- A data-loss or wrong-value defect in the register.

On fail: extend the run by one week and decide again the following Monday, or stop (section
7). The paper register stays the record either way, and the present routes go on. Do not
turn sending on to "test" it on production: rehearse on staging.

## 5. Cutover (after the owner's go): earlier draft, not to be followed

**The change from the present routes to eRegister gets a plan of its own.** It is agreed with
everybody it concerns before anything changes, on 18 January at the earliest. Until the GMS lead
gives the word in writing, every present route goes on.

The steps below, the part "After cutover" in section 7 and the cutover rows in section 8 are **not
that plan**. They are the earlier draft, in its older words: "the old route" is the present routes.
**Nobody follows them.**

Choose a quiet hour with the old route's owner, the GMS lead and the platform runtime on
hand. The aim is that exactly one system sends each hour.

From 18 January to the cutover, sending stays off, observers keep recording both ways, and
daily checks 1 to 3 and check 7 go on.

1. **Agree the first hour** that eRegister will send, in UTC, and the same hour the old
   route stops sending for 78958. Write both in the issue. The GMS lead tells every observer,
   reviewer and switch holder this hour before the flip. **Observers record both ways up to
   it**, and on paper until the week in step 7 ends.
2. **Preconditions** (plan, section 1.2): in production, `WIS2BOX_S3_ENDPOINT_URL`,
   `WIS2BOX_S3_BUCKET`, `WIS2BOX_TOPIC_HIERARCHY`, `WIS2BOX_S3_ACCESS_KEY_ID` and
   `WIS2BOX_S3_SECRET_ACCESS_KEY` set and a test file reaches wis2box.
   **`WIS2BOX_CAP_TOPIC_HIERARCHY` must be unset**: it is the switch for handing CAP warnings
   to wis2box, which uses the same storage settings. Also `EREGISTER_OBS_RECIPIENTS` set,
   `EREGISTER_SEND_REQUIRE_ACCEPTED` true, worker job `send_wis2_publications` running, the
   `eregister-sends` and `wis2-sends` monitors configured. Do not switch on without them:
   every approval would then store refused sends and alert duty, and no report would go out.
3. **Close the earlier hours first.** Every hour before the agreed one is approved, from the
   run and from the days after it: check 2 shows no missing, draft or waiting hour. An hour
   before the station's first hour (`send_from`, set in step 4) is recorded only, also a
   leftover draft or an hour keyed late from paper.
4. **Flip**, after the hour before the agreed one is approved and before the agreed hour
   itself:
   - Just before it, the GMS lead tells the observer on duty, the reviewer and **every switch
     holder** that sending is about to go on. The observer does not approve the agreed hour
     until told that it is on. From now on, everyone asks the GMS lead before they enter,
     change or approve an earlier hour (step 5).
   - A switch holder, on the GMS lead's word: **Turn sending on** on the Sending card in GMS
     Admin and enter the agreed hour as the first hour to send (UTC). Then read
     `sends_enabled: true` and that `send_from` in
     `GET /api/v1/eregister/stations/78958/settings`. The setting is the proof, not the card.
   - **Everybody reloads GMS Admin**: the observer, the reviewer and every switch holder, on each
     phone and computer where the register is open. A page opened before the flip can still show
     the "off" banner and the buttons that belong to it.
   - The GMS lead tells the same people at once that sending is on and stays on. Daily check 1
     ends here: a switch holder who has not heard would see no banner and turn sending off.
5. **Do not send any hour before the agreed one.** The old route already reported it, and
   WMO would get a duplicate (section 9, item 6). So after
   the flip, for any earlier hour: never press publish, email or Recover, and do not key,
   approve, correct or reopen one before the GMS lead has settled it with the platform runtime.
6. **Watch the first three hours.** For each: accepted, then
   `GET /observations/{id}/sends` shows WIS2 `sent` within 30 minutes and email `sent`, and
   `wmo-deliveries` counts the hour on time (this is where on time is first measurable).
   Platform runtime confirms the file is on wis2box and the old route sent nothing for these
   hours.
   **If the agreed hour was approved before the flip,** eRegister did not send it. Do not send it
   by hand or with Recover: the send buttons on the hourly register save what the form holds
   first, and that can replace the approved hour with a correction. The platform runtime has the
   old route send that hour too, and the next hour that is not approved yet becomes the agreed
   one. Write it in the issue, and the GMS lead tells everyone from step 4.
7. **Declare** the cutover in the issue once three hours are clean. The old method stays
   as fallback for one more week (paper record only, not sent), then the owner and GMS lead
   decide what happens to it.
8. **Look for an earlier hour that went out twice**, on the day after the flip and then every day
   for a week. The reviewer opens GMS Admin, WMO deliveries (`/wxproducts/hourly/deliveries`),
   which shows 30 days. Before the flip day no day has a report on time or late, and the flip day
   has none more than its hours from the agreed one on. If one is there, tell the platform
   runtime and the GMS lead, and do not correct or resend that hour before they answer.

## 6. Who flips `sends_enabled`, and how

| Step | Who | Call |
| --- | --- | --- |
| Off, before 20:00 on Thursday 31 December | Switch holder, asked by the platform runtime | GMS Admin, hourly register, Sending card: **Turn sending off** |
| Read | Anyone with register access | `GET /api/v1/eregister/stations/78958/settings` (`sends_enabled`). The banner on the page, just reloaded, proves "off"; no banner does not prove "on" |
| On, at cutover. Earlier draft, see the note at the start of section 5: nobody does this before the plan for the change says so | Switch holder, on the GMS lead's word after the owner's go | Same card: **Turn sending on** |
| Off again, if found on during the run | Switch holder, at once, without waiting for anyone | Same card: **Turn sending off** |
| Off again, rollback | Switch holder, on the GMS lead's word, at any hour | Same card: **Turn sending off** |

The card calls `PUT /api/v1/eregister/stations/78958/sending` with `{"enabled": false}` or
`{"enabled": true, "send_from": "<first hour>"}`. Never share a login.

**The first hour eRegister may send (`send_from`).** Turning sending on needs it. Every earlier
hour is recorded only on every send path: approval, publish, email, Recover, corrections and
imported hours. It is kept through a pause and can be changed only while sending is off. After a
rollback in which the present routes carried hours again, set a later first hour before turning
sending on, or those hours can be sent a second time.

A later first hour also holds back a correction of an hour that eRegister itself had sent
before. eRegister records it only; the GMS lead decides who sends the corrected report.

**Before a software roll back to a version without `send_from`, or a database downgrade past
`eregister_0019`, turn sending off.** The older version does not know the first hour.

**If turning off ends in an error,** sending can be off while an email or a file still waits to go
out. Look at `GET /observations/{id}/sends` for the latest hours. If a row says `queued`,
or you cannot tell, a switch holder makes the "off" call above once more, with the
platform runtime's help: repeating it is safe, and it cancels what is still waiting. The card may
offer only **Turn sending on** by then. Do not press it.

Every change records the person, the time and the before and after values in the audit
trail, and each refused WIS2 send is audited (entity `eregister_send_refused`).

## 7. Rollback

Two kinds, as the plan says: the run is a decision, not a repair.

**During the run.** The paper register and the Excel sheet stay the record, and the present routes go
to WMO. Either stop entering in eRegister, or continue record-only. Nothing has to be undone
elsewhere.

If eRegister sent an hour by mistake:

1. **A switch holder turns sending off at once** and reads `sends_enabled: false`. While it is
   on, every approval and every correction sends another report.
2. Do not resend or delete the hour. Tell the GMS lead and the owner the same day, with the cause,
   **privately**: the issue is public, and neither the send nor its cause goes there.
3. If its values were wrong, correct them in eRegister only after sending is off. That is then
   recorded only. Here eRegister was the sender, so **the GMS lead has the corrected report sent by
   the present routes,** and makes sure that it goes out only once on each of them: the report that
   the present sender sent for the hour may hold the same wrong values. For every other wrong report
   the rule at the top of this page applies.

**After cutover.** *Earlier draft, see the note at the start of section 5: nobody follows these steps
before the plan for the change replaces them.*

1. The GMS lead calls it. A switch holder turns sending off and reads `sends_enabled: false`.
   Approvals stop queuing sends at once, and files and emails still waiting are cancelled. If
   turning off ends in an error, they may not be: follow section 6. A file whose transfer has
   already started still goes out, and a sent file cannot be unsent.
2. Old route resumes for 78958 from an agreed hour (the GMS lead names it). **No hour before
   it may stay unsent.** Once that hour has passed, the reviewer first approves or rejects every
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
   eRegister or by the old route. The old route then sends **one** report for each hour left:
   - nothing went out: the latest approved values, or the paper record when eRegister has none;
   - earlier values went out, by either route: the latest approved values, marked as a
     correction.
3. Hours entered in eRegister while the old route was down are checked with the comparison
   script, and any hour that was not sent by either route is raised with the GMS lead.
4. Wrong data is never deleted. A draft is rejected (`.../reject`); an approved hour is
   corrected (`.../correct`), because reject is refused for it, and reopen is refused once its
   file is queued or sent. With sending off the correction is recorded only: the GMS lead has
   the old route send it.
5. Record the reason privately and fix before trying again; a second attempt restarts the
   count of days unless the owner agrees otherwise.

## 8. Communications

| When | Who tells | Whom | What | Channel |
| --- | --- | --- | --- | --- |
| When GMS chooses, before the run | GMS lead | Observers, reviewers | The notice below, or GMS's own words | Staff notice and the observers' guide |
| Training sessions (before 20:00 on 31 December) | Platform runtime with the duty forecaster | Observers | Walkthrough on staging, using the observers' guide | Session on staging |
| Thursday 31 December | Platform runtime | GMS lead, owner | Prerequisites ticked. The state of the switch goes to them privately | Issue comment that says only "prerequisites ticked" |
| Thursday 31 December, before 20:00 in Grenada | GMS lead | All observers, the person who sends the EDIS email, and whoever handles the present WIS2 route | The run starts with the 20:00 hour. The paper register, the Excel sheet, the EDIS email and the present WIS2 route all go on as today, until the GMS lead gives the word in writing | Staff notice |
| When a present record or route stops | GMS lead, once decided with the owner | Everybody who keeps that record or sends by that route | The word that stops it, with the first hour in UTC and in Grenada time, each with its date | In writing, confirmed by a call, and logged |
| Daily, only on a fail | Whoever did the check | GMS lead, platform runtime | The check that failed, and why | Privately, at once. The week's table shows checks 2, 4 and 5 later |
| Weekly (Sunday evening) | Reviewer | GMS lead, owner | Weekly table and recommendation, with Sunday's local review pending until Monday | Issue comment with these two only; the reasons go privately |
| Monday 18 January | GMS lead | Owner | Go or no-go recommendation against section 4 | Issue comment with the recommendation only; the reasons go privately |
| Before the cutover hour (earlier draft, section 5) | GMS lead | Observers, reviewers, switch holders | The first hour eRegister sends. Record both ways up to it, and approve every hour as soon as it is observed | Staff notice |
| At the flip (earlier draft, section 5) | GMS lead | Observer on duty, reviewers, switch holders | Sending is on and stays on, so check 1 ends. Ask before entering or changing an earlier hour | In person or by phone, then staff notice |
| Cutover hour (earlier draft, section 5) | Platform runtime | GMS lead, reviewers, switch holders, old-route operators, wis2box operator | Switch flipped, first hour reference | Privately, plus a call at the first hour |
| Any rollback (earlier draft, section 5) | GMS lead | Owner, observers, reviewers, switch holders, platform runtime, old-route operators | Reason, hour the old route resumes | Same day. The hour in an issue comment and a staff notice, the reason privately |
| After declaring (earlier draft, section 5) | GMS lead | Observers | eRegister is the method that sends; keep the paper record until the GMS lead says to stop | Staff notice |

Messages about WMO or other external parties go through the GMS lead; Barrels does not
contact them.

### A notice for the observers

GMS prepares the start of the run with its observers itself. This is a text that the GMS lead can use
or change; Barrels sends nothing to the observers. In the sentence that stops the email, the letters
and the two dates stay open: they are filled in only on the day that the GMS lead sends that word.

> **New eRegister starts Thursday 31 December at 20:00**
>
> Hi everyone,
>
> We're starting something new, and I'd love your help with it. From 20:00 on Thursday 31 December,
> please also put every hourly observation for Maurice Bishop International Airport (78958) into
> the new eRegister in GMS Admin.
>
> Everything you do now stays exactly the same: the paper register, the Excel sheet, the email
> through EDIS, and any other form or website where you enter the hour today. The new eRegister is
> the only extra step, and it comes last: send your usual report first, then fill in eRegister.
>
> **The dates**
>
> - First hour: Thursday 31 December at 20:00 Grenada time. That is 00:00 UTC on Friday 1 January,
>   so eRegister calls it Friday 1 January.
> - We compare every hour up to 19:00 on Sunday 17 January. Please don't stop there: keep all
>   of it going, every hour, until your GMS lead tells you otherwise in writing.
> - That includes the SYNOP email. It stops only when you get this in writing: "Stop the email
>   from hour X UTC on [date] (Y in Grenada on [date])." Hour X is the first hour you don't send.
>   When you get it, call your GMS lead on the number you already have and hear it confirmed before
>   you stop. Can't reach them? Keep sending.
>
> **For each hour**
>
> - Start on the first screen, before you press "New observation". Reload the page, wait a few
>   seconds, and look for the yellow note "Sending is switched off".
> - Is it there? Great: fill in the hour and press "Save and approve". A draft doesn't count. Not
>   there? Save a draft, please don't approve it, and call your GMS lead, at night too.
> - Typing alone doesn't keep you signed in. About half an hour after you last opened or saved
>   something, eRegister can sign you out, and what isn't saved is gone. So press "Save draft" now
>   and then during a long entry, and always before you leave the form. Wait for "Draft saved". Does
>   it show errors instead, or that it could not be saved? Write the readings in the paper register
>   before you go.
> - Back again? Did you save the draft because the yellow note was missing? Then please don't approve
>   that hour, also when the note is back, until you've called your GMS lead and heard that you may.
> - Was it only because you were called away? Your draft stays in the list, but it doesn't open in
>   the form again. Did you sign in 11 hours ago or more? Sign out and in
>   again first. Then start on the first screen: reload the page, check that it shows your own
>   name, and look for the yellow note "Sending is switched off". Not there? Please don't approve
>   anything, and call your GMS lead. Is it there? Then see which button you have:
>   - "New observation": the form is empty, and what you save replaces the whole draft. First type
>     the day and hour of your draft under "Date-Time", because the form starts with the hour of now.
>     Then type the whole hour again, every reading, from the paper register or the draft.
>   - "Continue" with an hour: that hour isn't saved yet, and what you typed is still there. Press it,
>     check the day and hour, compare every reading with the paper register, and fill in the rest.
>
>   Then press "Save and approve".
> - eRegister can ask two things then. "This observation has 1 note": read the notes above it, and
>   press "Approve anyway" only when your values are right. "The entry for ... is ...": check the
>   hour. Is it a draft of this hour "by you"? Press "Replace it with my values". Another hour? Press
>   "Go back" and correct the day and hour. Is it a colleague's, approved, or waiting for a check?
>   Press "Go back" and call your GMS lead first.
> - Please never press "Accept" in the list, unless you have called your GMS lead yourself and they
>   ask you to. It approves that entry as it is, and the list doesn't show that somebody is holding it.
> - eRegister sends nothing to WMO for now, but our public weather pages use your readings. So
>   please enter only real values, and correct a mistake right away and approve the correction.
> - Does eRegister show you a mistake after the report has gone out? A correction in eRegister
>   doesn't reach WMO, so please check the report that was sent. If it was wrong too, whoever sent it
>   sends the corrected one, the way you do today, and tells your GMS lead. Are they off duty, or do
>   you find it later? Call your GMS lead at once, at night too. Can't reach them? Leave a message
>   with the hour and the right values, and keep trying. Please correct the paper register and the
>   Excel sheet as well.
> - Please never press the send buttons or "Recover". Approving is all it needs.
> - Missed an hour? No stress. Put it in as soon as you can and let your GMS lead know.
>
> **If something isn't working**
>
> - Carry on with everything you do now, and tell your GMS lead. The paper register is still the
>   official record.
> - Can't sign in? Call your GMS lead, and please don't use someone else's account.
>
> **Before we start**
>
> - Sign in once with your own account, and come along to a practice session: [times].
> - Please practise only in that session, not in the real eRegister.
>
> Thanks so much, everyone. Any questions at all, just ask.

The GMS lead adds the practice session times and the shifts; neither is kept in this public
repository.

## 9. Code gaps

Checked against `dev` on 22 December 2026.

| # | Gap | State |
| --- | --- | --- |
| 1 | The email on approval and by hand is not held by the switch | Closed (#4261): approval queues neither send, and both hand sends are refused with 409. Confirm at the staging rehearsal |
| 2 | No control in GMS Admin | Closed (#4319) |
| 3 | Plan wording on hand sends | Closed: the plan says they are refused |
| 4 | Monitors with sending off | Closed (#4319): sends cancelled by the switch are not counted as failures, and the deliveries page shows "Sending off". Checked in the code, not on a running stack: confirm at the staging rehearsal |
| 5 | The comparison is manual, and passed an hour that neither record held | The false pass is fixed (#4667). Saving the sheet and the export by hand stays, acceptable for 17 days |
| 6 | An hour from before the cutover can be sent once sending is on again: by publish, email or Recover, by a correction, or because it is approved only then (a leftover draft, or an hour keyed late) | Closed in the code (#3041): the station's first hour to send (`send_from`, section 6). It does not hold back hours from a later pause: see the rollback note there. The plan for the change names the hour |
| 7 | The hourly register says "sending is on" when it could not read the switch | Closed in the code (#3041): the page and the card say that the switch could not be read, and it can then be turned off but not on. Check 1 and the flip still read the setting itself |
| 8 | An hour that has only a draft | Check 2 finds it: a draft fails the check. The missing-hour alert never replaces check 2 (#3041) |

## 10. Items outside the code

| Item | Issue |
| --- | --- |
| Per-station sending switch (PR #4261) and send refusal | #4228 |
| Comparison script (PR #4259) | #4227 |
| Observers' guide | #4226 |
| Send monitoring, before sending goes on | #645 |
| Weather stack and wis2box | #4083 |
