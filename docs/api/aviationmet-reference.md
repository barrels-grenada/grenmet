# aviationmet reference

**Status:** Active reference  
**Owner:** GMS (data); Barrels maintains the code  
**Last updated:** 2026-12-29

How features of `apps/api/fastapi/src/aviationmet/` work, moved out of its `AGENTS.md`
so agents load them only when they work on that feature. The AGENTS.md keeps the
invariants. Paths without a folder are files in `apps/api/fastapi/src/aviationmet/`.

## TAF desk

Routes `/aviationmet/org/tafs` (`taf_router.py`), logic in `service_taf.py`.

### What an amendment takes over (`taf_remaining.py`)

An amendment begins when it is drafted. Its copy holds the forecast for the hours that are
left, counted in whole hours as the text gives them:

- A TEMPO or PROB with no whole hour left is left out.
- A BECMG with none left, or an FM that has begun, is complete and goes into the base forecast
  in order of time: a BECMG changes what it names, an FM replaces everything.
- Any other group begins with the amendment.
- **All stays as typed** when a change has no safe place (an FM without wind or visibility, more
  than three weather codes), or when a group stands on the wrong side of an FM that has begun: an
  FM ends every group written before it, also one that is still to come. The coding check names
  what is over (`change_outside`) or out of order (`group_order`). Two groups on the same side of an
  FM say the same in any order.

An FM can end a TEMPO, BECMG or PROB before its time. The coding check says so while the TAF is a
draft (`fm_ends_group`), and the amendment leaves that group out. `changes_taken_in_at` on the open
amendment makes the desk say both: the base forecast is another one, and such a group is gone.

### A cancelled TAF, and an amendment that came too late

`POST .../amend` of a cancelled TAF needs `amends_cancelled: true` and is a 409 without it. A page
that was opened before a colleague cancelled the TAF does not know, and its amendment would undo the
cancellation.

`overtaken` on an open amendment says that it can no longer be issued: the TAF it amends was replaced
or cancelled, or no longer counts (below). Its drafter can discard it, also after the check. Any other
checked TAF cannot be discarded.

### Where a TAF stands (`place`)

`taf_in_force._standing` reads, in one query, the messages that count: for each aerodrome one of the
TAFs that have begun and one version of each still to come. GMS Pro, the public page, the refusals
below and the field `place` all come from it. `place` is `in_force`, `next`, `replaced`, `cancelled`
(its cancellation counts, so it can be amended) or null, as of the time of the answer: a page reads
again rather than working it out. `GET /aviationmet/org/tafs?current=true` gives every TAF that is in
force, next or cancelled, whenever it was drafted; the other lists give the newest first. An
amendment replaces the TAF it amends from its issue, not from its own start.

### When an older TAF no longer counts (`taf_in_force.stands`)

Issuing an amendment, amending and cancelling answer 409 when, for the same aerodrome, a message
with the same end of validity was issued later, or a TAF that ends later has begun. A cancellation
of that TAF changes nothing: the older one does not come back. The next TAF, issued ahead, does not
end the one in force before it begins.

### What stops a TAF (`met-taf-code-rules`, #4980)

With the release switch on, the check and the issue answer 422 for a TAF whose text has an `error`
in `findings`. The answer names up to three: the group, what is wrong and the rule. `stopped` says so
beforehand. A TAF that was checked before can then be discarded by its drafter. `warning` findings
stay advice, and so does everything with the switch off.

| Stopped | Rule |
| --- | --- |
| Wind direction not in steps of 10°, 000 with wind, a gust less than 10 kt above the mean, 100 kt or more not written `P99` | FM 51; Annex 3 App. 5, 1.2.1 |
| Visibility between two steps; fog or mist that does not fit the visibility | App. 5, 1.2.2 |
| `NSW` in the base forecast or beside other weather; a weather group twice; `UP` | App. 5, 1.2.3 |
| No cloud, `VV`, `NSC` or `CAVOK`; `NSC` beside cloud; layers out of order | App. 5, 1.2.4 |
| A BECMG of more than 4 hours; an FM that is not a whole forecast; a change that says nothing | App. 5, 1.3 |
| A change outside the validity; a period with a space inside (`2500/ 2502`) | FM 51 |

The desk writes its text from fields, so it cannot make a period with a space, and it refuses a change outside
the validity when a draft is saved. Only the copy that an amendment starts from can hold one. The rule still names them, for the plain-text composer and for reports read from outside
(`report_lookup.unreadable` uses the same pattern).

A routine TAF cannot be issued before `issue_from`. The organisation chooses that time with `taf_issue_time`
(`PUT /aviationmet/org/settings`, owners and admins, kept in the change history): `two_hours` or `one_hour` before the
validity, or `undecided`, the default. While it is undecided a TAF is accepted from two hours before and counts as late
only after one hour before.

A fault in the rules themselves never stops a TAF. The shift and home pages count "late" from the
same setting (`lib/shift/duties.ts`). An amendment has no earliest time.

Not written by the desk: `TX`/`TN` (only by regional agreement), `NIL`
and `COR` (amend instead).

### Text form and IWXXM

A period that ends at midnight ends at hour 24 (`1800/1824`). TEMPO, BECMG and PROB times are whole
hours, checked on input only, so that a stored TAF stays readable. A cancellation reads
`TAF AMD <icao> ... CNL`; rows issued before 23 December 2026 read `TAF CNL <icao> ...`.

`GET /aviationmet/org/tafs/{id}/iwxxm` (key `aviationmet.tafs.read`) gives the IWXXM 2025-2 document
of an issued TAF, AMD or CNL (`service_taf.iwxxm_record`). A draft or checked TAF is 409; an encoder
failure is an invalid record, not a 500. `iwxxm_source_text` maps the older cancellation header.
Tests: `tests/aviationmet/test_taf_iwxxm.py`.

## Met Office shift

- **Met Office shift handover** (`handover_router.py`, `service_handover.py`,
  `schemas_handover.py`; keys `aviationmet.handovers.{read,write,accept}`, held by the role
  `aviationmet-shift`). Organisation owners and admins read without that role, but writing and
  accepting are signatures and need it from them too (`grants.granted_keys`). Separate from the ops log's handover on
  purpose: the Met Office shares its organisation with the airport's log readers. An
  organisation's handovers form one line under one advisory lock: a new one names the newest
  it saw (`previous_id`, else 409) and answers for every item open there (else 422), so no
  fault gets lost. One shift has one handover, also after the roster moved its start: the same code with
  more than an hour in common is a 409. The original replacement operation creates a new row
  (`corrects_id`) by the same writer and needs a fresh acceptance. A handover with
  additions cannot be replaced. The page offers replacement only
  while the newest handover waits for its second signature. Someone
  else than the writer accepts, once, and says how many removals the text had when it was read
  (`seen_removals`, required; another number is a 409). `lines` are what the web app filled in, as the signer
  saw them. The API does not check them against the records.
- **Corrections after both signatures** (`POST …/handovers/{handover_id}/corrections`,
  `aviationmetAddHandoverCorrection`). The write key through a role grant
  admits a shift worker, including someone who did not sign. The server adds a dated note
  to `shift_handover_correction` under the same lock. It leaves both signatures and the
  original untouched. Each `HandoverPublic` includes `corrections` oldest first, with
  `text`, `created_at` and `created_by_name`. Send trimmed text (1–2,000 characters),
  `seen_corrections` and `seen_removals`. Either count changing means 409, including
  a retry after success. A handover awaiting acceptance, a replaced version or a 51st
  correction also gets 409. Earlier shifts still accept corrections.
- **Retention and removals.** The facts have no end date. The
  trigger refuses every UPDATE and DELETE with two exceptions: emptying who signed after
  `names_until` (731 days), which the daily job `remove_handover_names` does, and taking words
  about a person out (`POST …/removals`, key `aviationmet.handovers.remove`, organisation admins
  only). That covers every version of the handover, its remark, later corrections and the copies of its faults and
  actions elsewhere, and needs a `shift_handover_removal` row of the same transaction (who, when,
  a fixed reason, in how many places; never the words). A replacement says how many removals its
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

## Public aerodrome weather and plain-language summary

Owner runbook, switches and cost: `docs/operations/aviation-plain-summary.md`.

### Route

`GET /api/v1/aviationmet/public/aerodrome-weather` (`aviationmetPublicAerodromeWeather`,
`summary_router.py`). ADR-0025 zone `public`: no authentication, 600 a minute per IP
(`limiter`; the GMS web app calls it server side from shared egress addresses),
`Cache-Control: public, max-age=60`, 429 documented. Body `AerodromeWeatherPublic`
(`schemas_summary.py`):

| Field | Meaning |
| --- | --- |
| `aerodrome` | Always `TGPY` today. |
| `taf` | TAF or AMD in force, `{text, reported_at (issue time), valid_until (valid_to)}`, or null. Source `service_taf.in_force_for_gmspro(aerodrome="TGPY")`: the same rule and issuer organisation as GMS Pro. A TAF issued ahead appears when it begins. |
| `metar` | Current METAR or SPECI, `{text, reported_at (observed), valid_until (observed + 90 min)}`, or null. Source `src.aerodrome_reports.nearest` (wxproducts provides it; no new fetch, no module import). |
| `summary_status` | `off`, `pending`, `ready` or `unavailable`. |
| `summary` | `{headline, now, next_hours[], hazards[], generated_at}` or null (only with `ready`). |

The page `/services/aviation/metar-taf` always shows the official reports beside the summary.
The reports are returned whatever the summary does. `summary` is null when the feature is
off, either report is missing or expired, the daily cap is spent, Redis is unavailable,
or the model's answer was refused, cut off or failed a check.

### Generation (`summary.py`)

A read never calls the model. `request_summary` returns the reports at once with a
`summary_status` and never raises:

1. No `AVIATIONMET_ANTHROPIC_API_KEY` or the flag `aviationmet-plain-summary` off: `off`.
2. Both reports needed and unexpired (the earlier `valid_until` is the limit), else `off`.
3. Key `sha256(normalise(taf) + normalise(metar))` (`summary_check.fingerprint`; upper
   case, single spaces, no `=`). Redis hit: `ready` with it. Stored "none": `unavailable`.
   A corrupt entry counts as a miss. Redis unavailable or any other fault: `off`, nothing queued.
4. Miss: the pair is queued in Redis (`summary_store.queue`, once per pair) and the answer is
   `pending`. The next read after the worker has run shows `ready`.

The worker job `generate_summaries` (`jobs.py`, every 15 s, three pairs a run) calls
`generate_queued`: it re-checks key and flag (off: the queue is dropped), then per pair reads the
cache, takes the `SET NX` lock (75 s; no lock means another worker has it), reserves an attempt
against the day's counter (`reserve_call`; past the cap nothing is called and "none" is
remembered 2 min), calls `summary_client.generate` (below), checks the answer with
`summary_check.rejection_reason` and stores it for `min(12 h, time to the earlier expiry)`, at
least 1 s. A refused, cut-off, invalid or rejected answer is stored as "none" for 1 h, a provider
error (rate limit, 5xx, timeout) for 2 min. The lock is released only if still ours (WATCH/MULTI).

Why a Redis queue and a cron job: no ARQ enqueue-from-request helper exists, the platform outbox
holds a row lock open during its handler (the model call would sit in a transaction, #2596) and
observations and TAF issues publish no event to hook.

### Model call (`summary_client.py`)

`anthropic.AsyncAnthropic(api_key=<explicit>, base_url=<fixed>, timeout=20, max_retries=0)`
(an explicit key means the SDK reads no other credential; no retries so the cap counts every
attempt); `client.beta.messages.create` (not `parse`, which raises on a cut-off answer and hides the
stop reason) with model `claude-opus-5-5`, `output_config` effort `low` plus a JSON-schema `format`
from `anthropic.transform_schema(SummaryText)` (thinking is always on: no `thinking` argument),
`max_tokens=4000`, `fallbacks="default"`
with beta `server-side-fallback-2026-07-01`, and the fixed `SYSTEM` text in a cached block.
`stop_reason` is read before the content: `refusal` and `max_tokens` are reported as such.
`RateLimitError`, `APITimeoutError`, `APIConnectionError`, `APIStatusError`, any other
`AnthropicError` and an unreadable answer are logged by class name only (ADR-0037) and give no summary. Each call logs
input, output, cache-read and cache-write token counts.

### Checks (`summary_check.py`)

Every number in the summary must come from the two reports. A number that names a unit is
checked against that kind only (knots against wind speeds and gusts, degrees against wind
directions, Celsius against temperatures with their sign, feet against cloud heights, km and
metres against the visibility, CAVOK counting as 10 km, hPa against the pressure), so a direction
of 180 does not allow "180 knots"; other numbers (day, hour, minute, probability) may be any time
number in the reports. A converted or invented value rejects the whole summary. Advice wording (should, avoid, safe to, recommend, cleared) rejects it too. This is a
light guard, not a decoder: a number written as a word is not seen, which the prompt forbids.

`summary_phenomena.py` (#4492) rejects a hazard word the reports do not state, and a summary that
omits a significant phenomenon they do state: TS, CB, SQ, GR, FC, VA, WS, `+` groups, visibility
under 1000 m, a ceiling under 500 ft. A negated mention counts as neither.

### Tests and eval

`tests/aviationmet/test_summary.py` (queue, worker, cap, store), `test_summary_check.py`, `test_summary_route.py`,
`test_summary_client.py`; fixtures `tests/fixtures/tgpy_reports.json` (ten real-format reports).
`scripts/eval_taf_summary.py --i-accept-cost` is the billed offline eval; never run it from CI.
