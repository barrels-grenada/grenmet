# Work orders API

**Status:** Active reference
**Owner:** Barrels Grenada
**Last updated:** 2027-01-02

[ADR-0067](../adr/0067-airport-operations-modules.md) · #1880

Use an account session and the `X-Barrels-Organisation` header under
`/api/v1/workorders/org`. The organisation needs the `workorders` entitlement.
A missing header gives 400. A non-member, unknown organisation or foreign record
gives 404. A disabled product or missing permission gives 403.

## Roles

Owners and admins hold every key by their position, as in other products, and give
members a role through the organisation team routes. Each operation has a separate
organisation key. There are no API key scopes or default grants.

| Bundle | Access |
| --- | --- |
| `workorders-reporter` | Report a need and receive the new order |
| `workorders-officer` | Also read orders, assets, templates and schedules, take an open order, start, pause and complete work, tick checks and append comments, time, parts and photos |
| `workorders-manager` | Also assign, edit, cancel, close, send back and reopen orders, hide a line, maintain assets, create templates and create, edit, pause, resume or end schedules |
| `workorders-auditor` | Read orders, assets, templates and schedules; change nothing. Goes with `inspections-auditor` for an audit |

## Orders

`POST /orders` takes a title and place. Optional fields are description,
priority (urgent, high, normal or low), category, a paired `place_kind` and
`place_id`, `asset_id`, `template_id` and `due_at` (UTC if no offset).
Referencing an asset or copying a template checklist needs the corresponding
read key. The caller is the requester. Numbers start at `WO-YYYY-0001` for
each organisation and Grenada calendar year.

Use `GET /orders` with `status` for a board column (repeat it for several),
`mine=true` for a personal assignment, `reported_by_me=true` for own reports,
`unassigned=true` for outstanding work nobody has, `priority` (repeatable),
`late=true` for overdue outstanding work, `asset_id` for history, `number`,
`team`, `source_kind`, `source_id`, `place_kind` or `place_id` for an exact match,
`place` for the exact place text in any case, or `q` for a literal
case-insensitive search of the number, title, description and place.
`sort` is `created` (newest first), `due` (late first, no due time last) or
`priority`; the last two put work that is over at the end. Lists accept `page` and `size` and return
`data`, the filtered `count`, `page`, `size` and `total_pages`.

`GET /orders/{order_id}` includes checks, lines and a version starting at 1.
Every order change requires that `version` in the body and returns the updated
detail. Reload on a stale version (409). Invalid moves also return 409. Orders,
checks and lines carry the name beside each account id.

`history` is every step with `what`, `by`, `reason` and three times: `at` counts,
`recorded_at` is the server's and `occurred_at` is what the phone said. Start,
pause, complete and a tick take `occurred_at` for work done without signal. It
counts unless it is in the future or before the step before it. Of the changes to
one check the newest `occurred_at` counts (the server's time without it): an older
one that arrives later changes nothing and answers 200 with the order as it is.
Reopening clears every check. Send the `opening` on the screen with a tick: one made
after the reopening then counts even when the phone's clock is wrong, and one made
before it answers 409. Without `opening` the clock decides, and a tick from before the
reopening is not kept. Send `occurred_at` only for
a tick that waited for signal. The check in the answer says how it stands, so a tick
that was not kept shows there.

`GET /orders/summary` counts by status, late, unassigned, to check, and by age of
outstanding work. `GET /me` gives the account id and the keys held (`can`).

Every POST on an order and a tick need an `Idempotency-Key` header (400 without it). The
key belongs to one person and one order and is looked at before `version`, so a
repeated press gets the order as it is now with `Idempotency-Replayed: true`. A
repeated report gets its first answer. The same key with other content is a 409.

| Operation relative to the order | From | To |
| --- | --- | --- |
| PATCH the order with either `assigned_to` (active member user id) or `team` | open | assigned |
| POST `/take`, by a person with the start key, who then has it | open | assigned |
| The same PATCH, to change who has it | assigned, in_progress, waiting | unchanged |
| POST `/start` | assigned, waiting | in_progress |
| POST `/pause` with `reason` and optional `waiting_until` (a day) | in_progress | waiting |
| POST `/complete` | in_progress with all required checks ticked | done |
| POST `/close`, by someone other than who completed it | done | closed |
| POST `/resume` with `reason`, under the close key | done | in_progress |
| POST `/reopen` | closed | open, assignment and ticks cleared |
| POST `/cancel` with `reason` | open, assigned, in_progress, waiting | cancelled |

The person who completed the work, an owner too, gets a 403 with `code` `completed_by_you` at
`/close`. `completed_by`, `completed_at`, `closed_by` and `closed_at` are cleared
when the work goes back or the order reopens. The reason for sending work back is
a line with `returned` true. The audit keeps who had ticked each check.

Closed and cancelled orders are locked. Only a manager can reopen a closed order.
The organisation audit retains actor ids and status changes, excluding free text.

- PATCH `/details` with `title`, `description`, `place`, `priority`, `asset_id` or
  `due_at`. A null `asset_id` or `due_at` clears it. A new place clears the place
  reference. `checks` or `template_id` adds checks before the work is done.
- `GET /assignees` (not under an order) lists active members, id and name only,
  for who holds the assign key.
- PATCH `/checks/{check_id}` with `done` before completion. It needs no `version`
  and does not raise it. Setting what is set already changes nothing. Send the
  `opening` the order showed: a reopening clears the checklist, and a tick made
  before it answers 409.
- POST `/comments` with `text`, or `/lines` with positive `minutes` or a `part`
  and positive `quantity`. Comments, lines and photos need no `version` and do
  not raise it.
- POST `/lines/{line_id}/hide` with `reason` empties a line and detaches its
  photo, on a locked order too. It cannot be undone. The stored text stays in the
  database and the photo in storage. No route returns them through the order,
  and `GET /storage/files/{file_id}` answers 404 for that photo.
- Complete a private `workorder-photo` upload for app `workorders` through
  [storage](contracts.md#operations-photos-and-record-links-adr-0067). POST its
  `file_id` to `/attachments`. Up to 50 distinct photos are allowed per order.
  `GET /api/v1/storage/files/{file_id}` requires `workorders.orders.read`.

## Assets and prevention

Send an `Idempotency-Key` on POST to assets, templates and schedules. Retry a
lost answer with the same key and body within 24 hours. The key belongs to the
person, organisation and kind of record. The server stores the id and returns
the current record with `Idempotency-Replayed: true`. Reading later edits on
replay needs the corresponding read permission. Different content with the same
key returns 409. Older clients may omit the key.

Assets and schedules start at `version` 1. Send the version you read on PATCH.
Reload after a 409. A PATCH that changes the record raises the version, as does
the job when it creates an order. A no-op PATCH returns the current record and
version. Older clients can still omit the version and will miss the stale edit
check.

- GET or POST `/assets` with name, code, kind, place and optional note and
  `in_service`. Search with `q`. Read by id at `/assets/{asset_id}` or scan a
  label and GET `/assets/by-code/{code}`. Codes are stable, unique per organisation
  and stored uppercase. Use 1–24 ASCII letters, digits, underscores or hyphens,
  starting with a letter or digit. The code conveys no authority.
- PATCH `/assets/{asset_id}` with `in_service=false` to retire an asset. Its
  orders remain available. New work and preventive generation stop for that asset.
- GET or POST `/templates`. A template contains title, description, priority,
  category and ordered checks with `label` and `required`.
- GET or POST `/schedules`. Supply `template_id`, `asset_id` or a place,
  `first_due`, `every` and `unit` (days, weeks or months). An omitted place
  comes from the asset. Lists sort by `next_due` then `id`, both ascending.
  Filter with `asset_id`, `active=true` (active) or `active=false` (paused).
  Omit `active` to include ended schedules.
- GET `/schedules/{schedule_id}` for one schedule. PATCH that path with the
  fields to change. A new asset supplies its place unless you give a place.
  A null `asset_id` detaches it and keeps the place. Naming an asset or
  template on PATCH needs its read permission. Issued orders keep their
  original text, place, asset and checklist.
- Changing `first_due`, `every` or `unit` selects the first occurrence on or
  after today in Grenada that is later than every date already issued for
  this schedule. This also applies while paused. Setting `active` to pause
  or resume keeps the due date unless the calendar changes.
- Editing, pausing or resuming requires `workorders.schedules.update`.
  PATCH with `ended=true` requires `workorders.schedules.end` and stops the
  schedule permanently. The schedule becomes inactive,
  retains its last due date for reference and refuses further changes (409).
  Its orders remain available. An older server treats an ended schedule as paused.
- The hourly job runs five minutes past the hour. It creates one order for the
  oldest outstanding date, due at 23:59:59 Grenada time, and advances to the
  first occurrence after today. Monthly dates clamp to the last available day
  and return to the original day when possible. The row lock and unique
  schedule/date pair protect retries.

## Messages

Enqueue the outbox message `workorders.open`, which only this module reads, with the organisation id on the envelope and
`organisation_id`, `source_kind`, `source_id`, `request_id`, `title`,
`description`, `place`, `priority` and optional `solve_before` (a Grenada day; the
order is due at its end), `request_number`, `change_number`, `latitude`, `longitude`, `photo_ids` and `reason` in the payload. A new request for an order that is
done but not closed sends it back to work; `reason` becomes a returned line of the order, which a manager can hide like any other line. `place` may be empty or null (the order then says
"Not given"). Unknown fields are ignored. A mismatched organisation or invalid payload is
dead-lettered. Repeat deliveries use the
same organisation, kind and id as a single source. Automatic orders have no
human requester.

`photo_ids` are finished private photos of the sending module (`inspections` for
`inspections.finding`) in the same organisation. The worker copies each into the
order as a line with `from_source`; who may read the order may read the copy. The
original keeps its own rule. A line without `file_id` is on its way, or could not
be copied when `photo_missing` is true. The order opens either way. A copy that was
given up leaves no object: ten minutes later the worker deletes what it may have written.

Opening an order that came from another module, each later status change and each new
assignment publishes the [integration event](integration-events.md) `workorders.order_changed`
in the same transaction. Any number of modules can consume it. Its data:

| Field | Value |
| --- | --- |
| `organisation_id`, `source_kind`, `source_id` | As in the request |
| `request_id` | The newest request this order answers, or the refused one. Null for a sender without it |
| `order_id`, `order_number` | The order, null when refused |
| `status` | An order status, `open` first, or `refused` |
| `version` | The order version, null when refused |
| `reason` | Why it was cancelled, `product_off` when refused, otherwise null |
| `repaired_by` | Account id of who completed the work, else null |
| `assigned_to`, `team` | Account id of the member, or the name of the team, that has the work; both null when nobody has it |
| `repaired_at` | When that person completed it, else null. Use this and not the time the message arrived |
| `completions` | Everybody who ever completed this order (`by`, `at`, and `recorded_at`: when the server heard of it, because `at` can come from the clock of a phone), also before it was sent back. Every message carries all of them |

The asking module makes a new `request_id` for every request:

- The same `request_id` again does nothing, also after a refusal.
- A new one while the order of that source is neither closed nor cancelled is answered
  with that order, at its present status and version. From then on the order's
  messages carry the new id.
- `request_number` rises with every request of one source. A request with a lower
  number than one already dealt with arrived late: it is remembered and changes nothing.
  Without a number the order of arrival counts.
- A new one after `refused`, `cancelled` or `closed` opens a new order.
- Without a `request_id` a source gets one order ever. After a refusal a new message
  opens it.

Ignore a message with another `request_id`, and within one request a version that is
not higher than the last one. When the organisation has no `workorders` entitlement
the source hears `refused` and no order exists. A closed order cannot be reopened
(409) while a newer one for the same source is unfinished. The source module owns the
consumer. Inspections confirms a settled order through the organisation hook before it
solves a finding. Opening, reopening and sending back share the source lock
with that confirmation.

`event_handlers.finding_changed` reads the event `inspections.finding_changed`
(`organisation_id`, `finding_id`, `number`, `priority`, `solve_before`, `photo_ids`,
`changed_by`), which says how the finding stands now. The unfinished order takes a priority
or date that differs from what the finding said before, and copies photos it was not given
yet. What a person set on the order stays until the finding itself changes there. News
with a `number` that is not higher is ignored. A change adds a `finding_changed` step and
raises the version, except on done work, whose version the check names.

`event_handlers.finding_accepted` reads the event `inspections.finding_accepted`
(`organisation_id`, `finding_id`, `accepted_by`). The unfinished order gets a
`finding_accepted` step, once until it goes back to work, and keeps its status. The person who has it is notified
(`workorders.finding_accepted`); without a person, the members who may cancel orders.
Nobody is notified about work that is done.

`event_handlers.finding_solved` reads the event `inspections.finding_solved`
(`organisation_id`, `finding_id`, `order_id`, `order_version`, `solved_by`). It closes the
order of that finding when the work is done, in the name of the person who solved it. An
order that is not done, that this person completed, or that is not at `order_version` any
more only gets a `finding_solved` step in its history.
