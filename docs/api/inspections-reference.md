# Inspections reference

**Status:** Active reference  
**Owner:** Airport operations inspections module  
**Last updated:** 2026-12-23

API for checklists, plans, inspections and findings (`src/inspections`, #1881).
No screens yet. All routes are under `/api/v1/inspections/org`, take a signed-in
member and the `X-Barrels-Organisation` header, and need the `inspections`
entitlement. Errors are `{"detail": "..."}`: 400 no organisation header, 401,
403, 404 (also another organisation's record), 409 state refuses, 422 invalid.

## Routes and keys

Keys start with `inspections.`. Roles: I inspector, S supervisor, V viewer.

| Route | Key | Roles |
| --- | --- | --- |
| `GET /templates`, `GET /templates/{id}` | `templates.read` | I S V |
| `POST /templates`, `POST /templates/starters/daily-airfield`, `PUT /templates/{id}/draft` | `templates.write` | S |
| `POST /templates/{id}/publish` | `templates.publish` | S |
| `GET /plans` | `plans.read` | I S V |
| `POST /plans`, `PATCH /plans/{id}` | `plans.write` | S |
| `GET /today`, `GET /occurrences`, `GET /inspections`, `GET /inspections/{id}` | `inspections.read` | I S V |
| `POST /inspections`, `POST /inspections/{id}/answers`, `PUT /inspections/{id}/paused` | `inspections.write` | I S |
| `POST /inspections/{id}/finish` | `inspections.finish` | I S |
| `POST /inspections/{id}/corrections` | `inspections.correct` | S |
| `GET /findings`, `GET /findings/{id}` | `findings.read` | I S V |
| `POST /findings`, `PATCH /findings/{id}` | `findings.write` | I S |
| `POST /findings/{id}/work-order` | `findings.order` | S |
| `POST /findings/{id}/solve` | `findings.verify` | S |
| `POST /findings/{id}/accept` | `findings.accept` | S |
| `GET /results/by-criterion` | `results.read` | S |
| Whose work a `person_work` subject is about | `persons.read` | S, and the inspector who started it |

## States

| Record | States |
| --- | --- |
| Template version | `draft` to `published` to `retired` |
| Occurrence | `upcoming`, `due`, `late`, `missed`, `under_way`, `done` |
| Inspection | `in_progress` and `paused` swap; `finished` is final |
| Finding | `open` to `work_ordered`, `solved` or `accepted`; `work_ordered` to `solved` or `accepted` |

An occurrence is `upcoming` before its time, `due` for `grace_minutes`, `late`
until `close_minutes`, then `missed`. Times are Grenada time. `overdue` marks
work under way or finished after `grace_minutes`. A paused plan adds no times;
times already missed stay missed.

## For the screens

- **Templates.** A criterion has `kind` `pass_fail`, `number` (`min_value`,
  `max_value`, `unit`), `text` or `choice` (`choices: [{value, fails}]`);
  `required`; `require_photo` and `require_note` (`never`, `on_fail`, `always`);
  `severity` of the finding a failure raises.
- **Start.** `POST /inspections` with `client_key`, `template_id`, and for a
  planned one `plan_id` and `due_at` (from `/today`, at most 12 hours ahead).
  Optional `subject` (`kind`: `place`, `asset`, `vehicle`, `contractor`,
  `person_work`; `reference`, `name`), `location`, `latitude`, `longitude`,
  `client_started_at`.
- **Answer.** One request per answer: `client_key`, `criterion_key`,
  `client_time`, and `result` (pass or fail), `number`, `text` or `choice`, or
  `result: "not_applicable"` for any kind; `note`, `photo_ids`. Each request
  replaces the criterion's answer whole. The newest `client_time` wins.
- **Offline.** Queue the start, then the answers, then finish. Resend with the
  same `client_key` until answered. A 409 on finish names what is still needed.
- **Photos.** Upload with app `inspections`, purpose `inspection-photo`; the
  uploader must be the person who sends the answer or finding. Reading one needs
  `findings.read`. Location metadata is removed.
- **Finish.** `{"signature_name": "..."}`. Failed criteria become open findings.
- **Lists.** `/today` has `occurrences` and `ad_hoc`; `/occurrences?date_from&date_to&state`
  (up to 62 days); `/findings?status&severity&open_only` (worst then oldest, with
  `by_severity` of all unsolved); `/inspections?template_id&location&status`;
  `/results/by-criterion?template_id&date_from&date_to` (`month`,
  `criterion_key`, `answered`, `failed`).

## Work orders

`POST /findings/{id}/work-order` moves the finding to `work_ordered` and enqueues
`workorders.open` once: `organisation_id`, `source_kind`
`inspections.finding`, `source_id`, `title`, `description`, `place`, `priority`
(`low`, `normal`, `high`, `urgent`). Until an answer comes,
`work_order_number` is null: asked, not ordered.

`workorders.changed` takes `organisation_id`, `source_kind`, `source_id`,
`order_id`, `order_number`, `status`, `version` and an optional `reason`, at
opening and at each change of status.

- A `version` not higher than the stored one is ignored.
- `refused` (no `order_id`, `order_number` or `version`): no work order exists.
  The finding goes back to `open` with `work_order_status` `refused` and
  `work_order_reason`, and can be asked for again.
- `done` or `closed` sets `awaiting_check`; a person then solves the finding.
  The message never closes it.

Without a work order module the message waits in the outbox and the finding
works alone.

## The starter checklist

A DRAFT written in our own words from the subjects of public ICAO guidance:
Annex 14 Volume I (maintenance, condition of the movement area, visual aids,
obstacles), Doc 9981 PANS-Aerodromes (aerodrome inspections) and Doc 9137 Part 8
(airport operational services). The document texts were not retrieved or checked
line by line. The authority must check it against the current editions and its
own rules, and approve it, before publishing.

## Not yet built

A link to a safety case (a later outbox message handled in `src/cases`; the
finding already has `safety_case_id` and `safety_case_reference`), notifications
for missed inspections, and removal of a person's name after a retention period.
