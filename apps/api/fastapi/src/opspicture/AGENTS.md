# opspicture AGENTS.md

Ops picture: a per-organisation read model kept up to date by integration events
(ADR-0079 decision 4, issue #2887). Notes: `__init__.py`.

## Owners and scope

- Platform module, tier `high`, schema `opspicture`, entitlement `opspicture`
  (in `entitlements.NO_API_KEY_PRODUCTS`: no API keys). It imports no product module (ADR-0077);
  it follows other modules only through `consumes` in `register.py`.
- One route, `GET /opspicture/org/picture` (`opspicture.read`, role bundle `opspicture-reader`),
  organisation from `X-Barrels-Organisation`. No write route: only handlers write.

## Invariants

- One row per `(organisation_id, section, source_id)`. A handler upserts on that key, never commits,
  and is idempotent on its own as well as through the receipt.
- An end event (cancelled, expired) sets `active` false; an issue never reopens it, so an end that
  arrives first stays ended. The read also hides items past `valid_until`.
- An unknown or new event name is ignored (logged at info), never an error.
  `aviationmet.*_amended` (#3492): the handler adds the new item and ends the one in `supersedes_id`; only the `consumes` entry waits for the publisher to declare it (add `"amended"` to `_STEPS` in `register.py`).
- A section whose product the organisation has not switched on is returned empty with
  `enabled: false`. Rows hold titles, times, an incident's place and checklist counts, no personal details.
- Incidents section (#2887 slice 2): `incidents.incident_opened`/`incident_closed`/`incident_reopened` feed it through `on_incident`: the newest step by event time wins (a late older step is ignored; the item's `occurred_at` is the time of the step applied); exercises publish nothing.
- Incident details (#4459): an incident item also carries `location`, `checks_done` and `checks_total` (from `IncidentEvent`; a place and counts, never a person). `incidents.checklist_updated` (one event per tick, and per edit of an open incident's place) feeds `on_checklist`, which only updates an existing item (one with `details_at` NULL too); `details_at` makes the newest event win. The incident place is free text, so the incidents section needs `incidents.incidents.read` too (`READ_KEYS`); without it the section is `enabled: false` and empty. No owner name: events carry no names of people. No flights section: `src/flights` is an experimental OpenSky cache of past-day movements, not a schedule, and this module imports no product module.
- The ops log section (#2887 slice 3): `opslog.entry_posted` (published for non-private entries only, key = entry id) becomes one item titled with the entry text cut to 200 characters. `opslog.entry_updated` (#4220, one event per edit, key = entry id and edit time) replaces that text, newest event time winning; a private one ends the item (`active` false, no text kept) and a late `entry_posted` cannot reopen it. A section that shows another module's free text needs that module's read key too (`READ_KEYS` in `service.py`: `opslog.entries.read`, `incidents.incidents.read`); without it the section is returned `enabled: false` and empty.
- Upkeep (#2887 slice 4, `maintenance.py`, worker job `maintain_opspicture` hourly at :25, `jobs.py`): `catch_up` replays from the stored events, the outbox rows of the `event:opspicture:*` topics of the last 48 h: dead rows are re-armed (`outbox.rearm`) at most `AUTO_REARMS` (1) times by this job, leaving the rest of `MAX_REARMS` to the operator (a row past that is counted in `refused` and skipped); dead rows that failed terminally (`last_error` `TerminalFailure`) are left dead, and pending rows waiting over an hour (longer than any back-off) are brought forward. A delivered row's payload is cleared, so only rows that never finished can be replayed; erased payloads are skipped. Safe to run repeatedly (receipt plus upserts). `prune` deletes rows 48 h after they ended (`active` false, by `updated_at`), lapsed (`valid_until`) or, for the ops log, were posted; an open item with no end time stays. Not yet: the p95 < 100 ms read check on staging data (not run yet).

## Tests

`tests/opspicture/`, `tests/test_module_boundaries.py`, `tests/test_permission_manifests.py`.
