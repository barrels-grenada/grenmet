# aviationmet AGENTS.md

Aerodrome and wind-shear warnings with a second-person check and a transmission
log (ADR-0079 decision 5, issue #2884). GMS owns the data (ADR-0033); Barrels
processes it. Module notes and what is not built yet: `__init__.py`.

## Owners and scope

- Product module, tier `high`, schema `aviationmet`, entitlement `aviationmet`.
- Routes in the `org` zone only, with two documented exceptions (GMS Pro and the public summary, below) (`/aviationmet/org/warnings`; `/aviationmet/org/access/me` lists the caller's own `aviationmet.*` keys for the desk), each behind one
  `aviationmet.warnings.*` organisation key declared in `register.py`. No
  superuser bypass, no API keys: the product is in `entitlements.NO_API_KEY_PRODUCTS`.
- Cooperates by eight integration events (`aviationmet.{aerodrome,wind_shear}_warning_{issued,cancelled,expired,amended}`,
  declared in `register.py`, published by `events.py`) and stored ids; never imports
  another product (ADR-0077).

## Invariants

- **Second-person rule is optional** (owner, 16 Dec, #4115): a second person may review
  forecaster work but must never be required. The organisation setting
  `require_second_person` (table `settings`, `GET/PUT /aviationmet/org/settings`, key
  `aviationmet.settings.manage` held by owners and admins only, no bundle) is **off by
  default**. Off: the author may check their own warning or TAF (the caller still needs the
  `check` and `issue` keys), and `drafted_by`, `checked_by`, `issued_by` still name who did each
  step. On: the drafter never checks their own work and the checker never issues it
  (`transitions.py`, 403). Either way no issue without a check. **Interim (expand step):** the
  `two_person` DB checks (`issued_by <> checked_by`) stay until a contract migration, due on or
  after 2027-01-05 and at least 7 days after this release, drops them. Until then, with the
  setting off, the checker still may not issue their own check: `transitions.py` answers 409
  (`_SELF_ISSUE_PENDING`, never a 500) and the desk offers no such action. When the contract
  ships, remove that guard and the desk's matching rule so the self-issue path opens. Changes to
  the setting are in the organisation history (`audit.py`). Every sentence below that says
  "two-person" applies only when the rule is on.
- **Independent check (rule on):** only the drafter edits a draft (403 otherwise), so the
  content a checker reads was written by the drafter alone.
- **A check names the revision it read** (`revision`, bumped by each edit); an edit since is a 409, so the checker approves exactly what they saw.
- **One transition table:** every status write is in `transitions.py`; the row
  lock in `service.py` settles concurrent moves.
- **Validity:** a draft or edit must not have ended and may start at most 24 hours
  ahead (`schemas.MAX_LEAD`) and at most 10 minutes ago (`schemas.PAST_TOLERANCE`); times need a zone. Check and issue refuse a warning
  whose validity has ended. An issued warning that has ended is not cancelled; the
  worker job `expire_warnings` (every five minutes) moves it to `expired`.
- **Amendment** (`POST .../amend`, key `aviationmet.warnings.amend`, held by every
  bundle that holds issue; a test enforces it): only an issued warning that has not
  ended; it creates a draft copy (`supersedes_id`) owned by the caller, one open
  amendment per warning (409; a partial unique index backs it), kind and aerodrome fixed; its `valid_from` is the later of the original's and now (the end is kept), so it never starts in the past.
  Check and issue are unchanged (two-person rule). Issuing it locks the amendment, then
  the old warning, marks the old `superseded` and publishes `…_amended` (key
  `<new id>:amend`, `supersedes_id` in the payload) instead of `…_issued`; if the old
  warning was cancelled or expired meanwhile the issue is a 409.
- **Consumers of `…_amended`** replace the warning named by `supersedes_id` with this
  one: no `…_cancelled` or `…_expired` event is ever sent for the superseded warning.
- **Discard** (`POST .../discard`, the write key): a draft only, by its drafter only
  (403 otherwise, 409 once checked); the row is kept as `discarded`, so an abandoned
  amendment draft stops blocking a new amendment. No event.
- **Cancel has its own key** (`aviationmet.warnings.cancel`), separate from issue.
  Every default bundle holding issue also holds cancel (a test enforces it), so a
  false warning is always cancellable; a custom role with issue only cannot cancel.
- **Issue and cancel** each write one `transmission` row and publish one
  `aviationmet.*` integration event in the caller's transaction (expiry publishes
  the `_expired` event); the key is `<warning id>:<issue|cancel|expire|amend>`,
  so a repeat adds nothing. The ops picture (`opspicture`, #2887) consumes the first three steps; `.amended` needs a handler there (it must also end the superseded item). The text as sent is kept on the warning.
- **Transmission log is insert only:** a database trigger refuses UPDATE and DELETE,
  and its foreign keys restrict. Test cleanup lifts the trigger in `tests/conftest.py`.
- **Free text** (`remarks`, `runway`, the cancel reason) is limited to the AFTN character set (no `=`,
  no line breaks, no `NNNN` or `ZCZC`); it flows into the text sent.
- **Briefing record and SIGMET coordination log** (#4103, `briefing_router.py`,
  `service_briefing.py`; keys `aviationmet.briefings.{read,write}` and
  `aviationmet.sigmet_log.{read,write}`): add and read only. Each row is insert
  only, kept two years (`retain_until`, 731 days after the event); triggers refuse
  UPDATE, and DELETE until `retain_until`. The event time may not be in the future.
  `recipient_name` is personal data GMS owns (ADR-0033).
- **Met Office shift handover** (`handover_router.py`, `service_handover.py`,
  `schemas_handover.py`; keys `aviationmet.handovers.{read,write,accept}`, held only by the role
  `aviationmet-shift` and organisation admins). Separate from the ops log's handover on
  purpose: the Met Office shares its organisation with the airport's log readers. An
  organisation's handovers form one line under one advisory lock: a new one names the newest
  it saw (`previous_id`, else 409) and answers for every item open there (else 422), so no
  fault gets lost. One shift has one handover, also after the roster moved its start: the same code with
  more than an hour in common is a 409. A correction is a new row (`corrects_id`), by the same writer, and is accepted again. Someone
  else than the writer accepts, once. `lines` are what the web app filled in, as the signer
  saw them; the API does not check them against the records. The facts have no end date; the
  trigger refuses every UPDATE and DELETE with two exceptions: emptying who signed after
  `names_until` (731 days), which the daily job `remove_handover_names` does, and taking words
  about a person out (`POST …/removals`, key `aviationmet.handovers.remove`, organisation admins
  only). That covers every version of the handover, its remark, and the copies of its faults and
  actions elsewhere, and needs a `shift_handover_removal` row of the same transaction (who, when,
  a fixed reason, in how many places; never the words). A correction says how many removals its
  writer saw (`previous_removals`, else 409), so that removed words do not come back. The writer
  sees on the page that words were taken out of what they signed. The answer names the other handovers that
  hold the same words.
- **What left the office** (`sent_router.py`, `service_sent.py`, `report_lookup.py`; read with
  `aviationmet.handovers.read`, recorded with `aviationmet.sent_reports.record`). METARs, SPECIs
  and TAFs still leave by hand through another system. A job asks aviationweather.gov every
  ten minutes what it holds of our aerodrome (`found_report`), and staff record a sending by
  hand (`sent_report`). Neither overwrites the other, and nothing here sends a report. A wrong
  entry gets a newer one that names it (`replaces_id`); without `sent_at` it means "not sent
  after all". `report_lookup` holds the times in which each list answered: "not found" means nothing
  outside of them, and an empty list is no answer. The TAF desk's own issue record is separate and stays so.
- **What a handover fills in** (`GET …/shift-records`, `service_shift_records.py`, key
  `aviationmet.handovers.read`): shift staff hold no key to the products, the register or the
  roster, so this gives them states only, never a draft's text or a name. Those sources meet in
  the kernel hook `src/shift_records.py`; they are the Met Service's, so only its organisation
  (`NOTIFICATIONS_GMS_ORGANISATION_ID`) gets them. Null is "could not be read", never "nothing".
- **What a shift owes** (`settings.shift_duties`, #4977): the forecasts of each shift, saved by an
  owner or admin on `/handover/duties`, with a change history. Null means the usual ones, which
  only the page knows (`lib/shift/duties.ts`). Each forecast once a day and outlooks six hours
  apart, because the page finds what was issued by day and hour. A writer sends the list they
  saw (`shift_duties_before`); another one by then is a 409. Overdue notices do not read it.
- **Release switch** `MET_SHIFT_PAGE` (`src/feature_flags/releases.py`): while it is off, the
  routes of the handover, `shift-records` and `sent-reports` are 404 and `look_for_reports`
  asks nothing. Not behind it: `…/removals` and the daily `remove_handover_names`, because what
  was written while it was on can still name somebody. The page is behind it, so while it is off an
  organisation admin calls `POST …/removals` by hand, or the switch goes on for as long as it takes.

## TAF lifecycle (#4101)

- Table `taf` (`Taf`), one row per message: `TAF`, `AMD` (draft copy with `supersedes_id`
  and a required `reason`) or `CNL` (born issued, `supersedes_id` names the TAF it withdraws).
  Routes `/aviationmet/org/tafs` in `taf_router.py`; logic in `service_taf.py`; text in
  `rendering_taf.py`; bodies in `schemas_taf.py` (structured base and change groups; drafts 6 to 30 h).
- Keys `aviationmet.tafs.{read,write,check,issue,amend,cancel}`. Same optional second-person
  rule as warnings (`transitions.py` `*_taf`). Every bundle holding
  `tafs.issue` also holds `amend` and `cancel`; a bundle holding `check` never holds `issue`
  (a test enforces both).
- **Routine validity** (`taf_schedule.py`, owner 16 Dec): the check refuses a TAF that is not valid
  for exactly 24 h from 00, 06, 12 or 18Z (when it goes out: see Earliest issue). An AMD
  keeps the original's validity end and never starts before it (it starts mid-period, so the start
  rule does not apply). `GET /aviationmet/org/tafs/next-window` gives the next validity, from when and by when to issue it.
- Issue records `issued_at` and `lead_time_minutes` (valid start minus issue; negative when late).
  Issuing an AMD supersedes the old TAF and records `delta`. Cancelling sets the TAF `cancelled`
  and archives the CNL row. A cancelled TAF that has not ended can be amended, only with
  `amends_cancelled`: the AMD supersedes the CNL and has no `delta`. No expiry job, no integration events.
- Discard: a draft, or a checked AMD that is `overtaken` (can no longer be issued), by its drafter only.
- **What an amendment takes over** (`taf_remaining.py`): the forecast for the hours that are left, or
  everything as typed when a change has no safe place or a group is on the wrong side of a begun FM.
- **Never past a newer TAF** (`taf_in_force.stands`): issuing an AMD, amending and cancelling are 409
  once a later message for that aerodrome and end of validity was issued, or once a TAF that ends later
  has begun, cancelled or not. They and discard take one advisory lock per organisation before any row
  (`_one_at_a_time`); keep that order.
- **In force** (`taf_in_force.py`, the only place that decides it): the begun TAF that ends last, in the version issued last; a CNL there means none. Every `TafPublic` carries its `place`; pages show it and work out nothing. Change `tests/fixtures/taf_in_force.json` first.
- **Coding findings** (`service_taf.findings_of`, #4102, #4980): a draft or checked TAF carries `findings`, what the coding rules say about its text. A `warning` is advice. An `error` stops the check and the issue (422, `stopped`) behind the release switch `met-taf-code-rules`; a fault in the rules themselves never does. Saving a draft is never stopped.
- **Earliest issue** (`taf_schedule._LEADS`, same switch): a routine TAF is not issued before `issue_from`; an AMD has no such limit. The time is the setting `taf_issue_time`: `two_hours`, `one_hour` or `undecided` (default; opens at two, late after one). The shift and home pages count "late" from the same setting (`lib/shift/duties.ts`).
- **Watch on the TAF in force** (`service_taf_watch.py`, #4102): reads carry `report_check` for the TAF whose `place` is `in_force`: how the newest METAR or SPECI of the last 90 minutes (`src.aerodrome_reports`, never a new fetch) differs from it, by `iwxxm/taf_watch.py`. Advice only: it sends and stores nothing. No answer within 2.5 s reads as "no report", what cannot be read as `not_compared`, never as a failed request.
- **Verification** (`verification_source.py`, #4102): gives issued original TAFs (time and text only, one organisation) to forecast_verification; no author, checker or issuer leaves the module.
- **IWXXM** (`GET /aviationmet/org/tafs/{id}/iwxxm`): built on request from `issued_text` with `src/iwxxm`; never stored, never sent.
- How amendments, the text form and IWXXM work: `docs/api/aviationmet-reference.md`, "TAF desk".

## GMS Pro read (slice 2, owner decision 16 Dec)

- `GET /aviationmet/gmspro/tafs/latest` (`gmspro_router.py`; no zone segment, like the `/models` routes): the only non-`org` route.
  Gate is `src.gmspro.access.GmsProReader` (restates the models-guidance rule; ADR-0077 forbids the import) (entitled `gmsdash` organisation
  member, or GMS staff with `gmsdash.guidance.view`); no `aviationmet.*` key.
- Returns ISSUED TAFs only: status `issued`, type `TAF` or `AMD` (never CNL, draft, checked,
  cancelled, superseded, discarded), the one in force per aerodrome (`taf_in_force.py`: a TAF issued ahead appears when it begins), from the one organisation named by
  `AVIATIONMET_ISSUER_ORGANISATION_ID` (default `gaa`; empty returns nothing). Body `GmsProTaf` carries no user ids or notes; keep it narrow.
  Warnings, briefings and METAR are not exposed.

## Plain-language summary (public, off by default; owner 19 Dec)

- `GET /aviationmet/public/aerodrome-weather` (`summary_router.py`, zone `public`, 600/min per IP; the second non-`org` route): the current TGPY TAF (`service_taf`, same issuer rule as GMS Pro) and METAR (`src.aerodrome_reports`, never a new fetch) as issued, plus `summary_status` and `summary` (`summary.py`).
- **Off unless** flag `aviationmet-plain-summary` is on AND `AVIATIONMET_ANTHROPIC_API_KEY` is set; otherwise `summary` is null and nothing is called. Never a summary of a missing or expired report (METAR current 90 min, TAF to `valid_to`).
- **A read never calls the model:** it returns stored or `pending` and queues the pair in Redis; the worker job `generate_summaries` writes it. One billed attempt per distinct pair, under a daily cap (`AVIATIONMET_SUMMARY_DAILY_CALL_CAP`); no Redis means no call. A fault never hides the reports.
- `summary_client.py` is the only Anthropic caller. `summary_check.py` and `summary_phenomena.py` (#4492) reject a summary with a number or hazard the reports do not state, a significant one it omits, or advice. Tests mock the client; never run `scripts/eval_taf_summary.py` without the owner (billed).
- Owner runbook and cost: `docs/operations/aviation-plain-summary.md`; reference: `docs/api/aviationmet-reference.md`.

## Tests

`tests/aviationmet/` (`test_second_person_setting.py`, `test_taf.py`, `test_gmspro_tafs.py`, `test_summary*.py`, transitions, rendering, routes, validity), the cross-tenant
matrix, the state-machine inventory row, `tests/organisations/test_api_keys.py`.
