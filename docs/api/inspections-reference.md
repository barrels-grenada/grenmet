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

The role "Inspection auditor" (`inspections-auditor`) holds every read key,
`persons.read` too, and no other: each write answers 403. For an audit give it by
name, with an end date, together with `workorders-auditor`. The end date is not
enforced: without one the role lasts until it is taken away. Roles add up, so the
auditor must hold no other role of these products.

| Route | Key | Roles |
| --- | --- | --- |
| `GET /me` | any key of this product | I S V |
| `GET /templates`, `GET /templates/{id}` | `templates.read` | I S V |
| `POST /templates`, `POST /templates/starters/daily-airfield`, `PUT /templates/{id}/draft` | `templates.write` | S |
| `POST /templates/{id}/publish` | `templates.publish` | S |
| `GET /plans` | `plans.read` | I S V |
| `GET /plans/assignees`, `POST /plans`, `PATCH /plans/{id}` | `plans.write` | S |
| `GET /today`, `GET /places`, `GET /occurrences`, `GET /inspections`, `GET /inspections/{id}` | `inspections.read` | I S V |
| `POST /inspections`, `POST /inspections/{id}/answers`, `PUT /inspections/{id}/paused` | `inspections.write` | I S |
| `POST /inspections/{id}/finish` | `inspections.finish` | I S |
| `POST /inspections/{id}/corrections` | `inspections.correct` | S |
| `GET /findings`, `GET /findings/{id}` | `findings.read` | I S V |
| `POST /findings`, `PATCH /findings/{id}` | `findings.write` | I S |
| `POST /findings/{id}/work-order` | `findings.order` | S |
| `POST /findings/{id}/solve` | `findings.verify` | S |
| `POST /findings/{id}/accept` | `findings.accept` | S |
| `GET /results/by-criterion` | `results.read` | S |
| Whose work a `person_work` subject is about, and the words, photos and findings of that inspection | `persons.read` | S, and the inspector who started it. Others read their own answers in full; of other people's answers `answered_by`, its name and `severity` are null too |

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

- **Who and what.** `GET /me` is `{user_id, can}` with the keys held here. Beside
  every account id stands its name (`started_by_name`, `raised_by_name`, ...), null
  when the account has none to show. `GET /places` lists places to suggest.
- **Templates.** A criterion has `kind` `pass_fail`, `number` (`min_value`,
  `max_value`, `unit`), `text` or `choice` (`choices: [{value, fails}]`);
  `required`; `require_photo` and `require_note` (`never`, `on_fail`, `always`);
  `severity` of the finding a failure raises.
- **Saving a draft.** `PUT /templates/{id}/draft` takes `based_on: {version, revision}`,
  the content that was opened: the draft, or the published version where there was no
  draft. When something else is there now, the answer is 409 `draft_changed` with
  the `version` and `revision` there now, and nothing is saved. The same save sent twice
  is saved once. Without `based_on` nothing is compared.
- **Who to name on a plan.** `GET /plans/assignees` is `{data: [{user_id, name, role}]}`
  by name: the members who may do an inspection. `role` is `supervisor` for whoever may
  also change plans, else `inspector`.
- **Start.** `POST /inspections` with `client_key`, `template_id`, and for a
  planned one `plan_id` and `due_at` (from `/today`, at most 12 hours ahead).
  A planned one cannot be about a person's work (422), because the plan shows its
  place. Optional `subject` (`kind`: `place`, `asset`, `vehicle`, `contractor`,
  `person_work`; `reference`, `name`), `location`, `latitude`, `longitude`,
  `client_started_at`.
- **Answer.** One request per answer: `client_key`, `criterion_key`,
  `client_time`, and `result` (pass or fail), `number`, `text` or `choice`, or
  `result: "not_applicable"` for any kind; `note`, `photo_ids`. Each request
  replaces the criterion's answer whole. The newest `client_time` wins; one more
  than 5 minutes in the future counts as the time of arrival. A page that shows
  the answers sends `seen_key`: the `client_key` of the answer it showed at that point,
  or `""` for none. When another answer counts by then, nothing is saved (409
  `newer_answer`): show both, and send again with the new key only if the person says
  so. An answer that names the one it saw takes its place at once, whatever the two
  clocks say; each keeps its time as it was sent. Against an answer that arrived after
  the one it names, the times decide. A queue of offline answers leaves `seen_key` out.
- **A fault behind another answer.** A fault that lost, and that no later answer names,
  has `needs_decision: true` in `replaced_answers` (and in the reply to an offline one):
  a wrong clock may have hidden it. Show it beside the answer that counts. The next
  answer to the point names it in `seen_faults` (a list of `client_key`) and so decides
  about it; an answer that is still right is sent again. Until then finishing answers
  409 `still_needed` with `needs: "decision"`. Every answer gives back its `seen_key`
  and `seen_faults`, which say why one with a later time can be replaced. In an
  inspection of a person's work, only the inspector who started it, `persons.read` or
  whoever reported the fault can name it (also in `seen_key`); others get 409
  `fault_withheld`. Owners and admins hold every key, so somebody always can.
- **Offline.** Queue the start, then the answers, then finish. Resend with the
  same `client_key` until answered. When the person changed a fault of their own before
  it was sent, the later answer names it in `seen_faults`. A 409 on finish names what is still needed.
- **Photos.** Upload with app `inspections`, purpose `inspection-photo` (needs `findings.write`); the
  uploader must be the person who sends the answer or finding. Reading one needs
  `findings.read`; one about a person's work follows the rule of that inspection (404).
  One not sent with anything yet opens for its uploader and `inspections.persons.read`.
  Location metadata is removed.
- **Finish.** `{"signature_name": "..."}`. Failed criteria become open findings.
- **Lists.** `/today` has `occurrences` and `ad_hoc`. Each planned round includes
  `earliest_start_at`, 12 hours before it is due. `/occurrences?date_from&date_to&state`
  (up to 62 days); `/findings?status&severity&open_only&awaiting_check&location&no_location` (worst then
  oldest, with `by_severity` and `by_place` of all unsolved the caller may read, whatever
  the filters). `location` matches exactly; `by_place` is `[{location, count}]`, most
  first, with `location` null for those without a place; `/inspections?template_id&location&status`;
  `/results/by-criterion?template_id&date_from&date_to` (`month`,
  `criterion_key`, `answered`, `failed`).

## Creating and changing inspection setup

Send an optional `Idempotency-Key` on `POST /plans`, `POST /templates` and
`POST /templates/starters/daily-airfield`. For 24 hours a repeat by the same
person in the same organisation returns the same record. Reusing a key for
different content returns 409. Plan creation checks the 200-plan limit in the
same transaction as adding the plan and its first schedule period. A plan with
no name takes the checklist name and location when first saved. A retry uses
the saved plan even if the checklist has since been renamed.

A plan returns `state_key`. Send it with `PATCH /plans/{id}` to change, pause
or resume the plan. The API checks the key under the plan lock and returns 409
if the plan changed. A request without a key applies the fields it sends.

## Work orders

`POST /findings/{id}/work-order` moves the finding to `work_ordered` and enqueues
`workorders.open` once: `organisation_id`, `source_kind`
`inspections.finding`, `source_id`, `request_id` (new for every request),
`request_number` (one higher for every request of the finding), `change_number`,
`title`, `description`, `place`, `priority` (`low`, `normal`, `high`, `urgent`)
`solve_before` (date) and `reason` (why the last repair did not help, else null). Until an answer comes,
`work_order_number` is null: asked, not ordered. For a finding about a person's work the
order gets the words of the checklist and no `place`, position or photos.

The integration event `workorders.order_changed` carries `organisation_id`, `source_kind`, `source_id`,
`request_id`, `order_id`, `order_number`, `status`, `version` and optional
`reason`, `repaired_by`, `assigned_to` (user ids) and `team`, at
opening, at each change of status and whenever somebody else gets the work.

A finding shows who has its order in `work_order_assigned_to`,
`work_order_assigned_to_name` or `work_order_team`. These are null for a caller without
`workorders.orders.read`; `work_order_taken` says to everybody whether a member or a team
has it. The answer to a change (`POST`, `PATCH`) leaves them null too: read the finding
again. A cancelled order, a new request and `not-solved` clear them. A delayed
reply cannot put a deleted account back as the assignee.

- Another `order_id` than the one heard of, or a `version` not higher than the
  stored one, is ignored. Reopening a finding remembers the previous request and
  version. Newer news of that request can identify the repairer while the current
  order is still unheard.
- `cancelled` puts the finding back to `open` with the reason and clears the
  order's id and number; ask again. Whoever had that order at the end, started,
  resumed or finished work on it, ticked a check or wrote time or parts on it, cannot
  solve the finding until later work for it is finished and not sent back or opened again. A comment or a
  photo does not count, and a team that never started bars nobody.
- An older order can be opened again after a newer one. Until it is closed or cancelled
  the finding cannot be solved (409); whoever finished it last cannot solve it either.
- With the product `workorders` off, nothing is sent: the answer is the open
  finding with `work_order_status` `refused` and the reason.
- `refused` (no `order_id`, `order_number` or `version`): no work order exists.
  The finding goes back to `open` with `work_order_status` `refused` and
  `work_order_reason`, and can be asked for again.
- `done` or `closed` sets `awaiting_check`; a person with
  `inspections.findings.verify` (the supervisor role) then solves the finding,
  never the person in `repaired_by`. The message never closes it.
  With Work orders on, the solve checks that the order is still settled and the
  finding has its latest repair update. A reply in transit can require a reload.
- With `workorders` off nobody waits for `done`; then the person in
  `work_order_assigned_to` cannot solve it either. A finding solved before the work was
  reported done says `repairer_unknown`. Later news settles that, and
  `closed_by_repairer` says when the same person did both.
- A photo or a higher severity from an answer of the same round reaches the order like a
  change of the finding.


## Solving, points not checked, history

- A finding is to be solved within 1 day (critical, high), 7 (medium) or 30
  (low). `solve_within_days` (1, 7, 30) or `solve_before` (date) changes it.
- An answer `not_checked` needs a `note` saying why; `not_applicable` needs one
  too, and only where the criterion has `allow_not_applicable`. A finished
  inspection counts `not_answered`, `not_applicable` and `not_checked`; with no
  failure it has no `result` if a point was not checked or nothing was judged.
- A start names `template_version`: the current one, or the one that was published at
  `client_started_at` (else now). A planned round counts as started 12 hours before its
  due time at the earliest, so it needs the version of that time or a later one. Publishing names the draft's `version` and
  `revision`.
- Answers are ordered by the phone's own time, except over one that was seen (see Answer). `replaced` says an answer lost;
  `replaced_answers` keeps them. Finishing sends `answer_keys`, the current
  answers the signer saw (409 if they changed).
- `missed` stays on an occurrence started after `missed_after` by the phone's
  time (`state=missed` lists it); `unfinished` marks one left open.
- A finding raised by hand has a `client_key`. Its raiser cannot accept it (they
  may solve it), the named repairer cannot solve it, and lowering its severity
  needs `severity_reason`; all three acts keep who did them.
- `/inspections?subject_kind&subject_reference` is the history of one thing.

Later: fault wording per point; tower told and last heard; open findings sent
with a section; a reason for a missed inspection; vehicles on a plan.

## Faults on a round

- A failing answer takes `severity`, `immediate_action`, `location`,
  `latitude`, `longitude`. A level below the point's needs `severity_reason`.
- `raise_now`, or a critical level, makes the finding at once; finish adds none
  for that point. `known_finding_id` makes none while that finding still stands and is one
  of `open_findings` (same point, checklist, thing and place; a thing is the same kind and
  `reference`, and one without a reference has none): one solved
  meanwhile makes a new finding, and an accepted one does when the fault is worse than
  what was accepted. An inspection lists `open_findings` of earlier rounds.
- Publishing needs `severity` and `fault_label` on every point that can fail.
- `client_started_at` and `client_finished_at` judge `missed` and `overdue` when
  plausible, and a planned round may name a due time the plan had when the phone
  started, though the plan was changed or paused since; `received_late` marks a round that arrived after `late_after`.
- An ordered finding is solved only after its work order is reported done (409
  before that), and not by the person who repaired it (403). While the product
  `workorders` is off no such report can come, so solving does not wait for one.
- `POST /findings/{id}/not-solved` with a `note` opens an ordered finding again, once
  the work is reported done or while no order was heard of. In the second case it is
  solved only after the news that the request was refused, cancelled or done (409). Asking for a work order
  again sends the note along: an order still waiting to be closed goes back to work.
- A finding carries `state_key`, another one after every change that matters to a check.
  `solve` and `not-solved` take it back (optional) and answer 409 `finding_changed` when
  the finding changed since, so that a page read earlier cannot close it. Always send it.
- `can_solve` and `can_mark_not_solved` tell the signed-in person which check actions
  the API permits from the current state, including opening a finding again before any
  order is heard of or solving it while Work orders is off. Read a finding to know them:
  the answer to a change leaves both false.
- A finding holds at most 50 photos; `solve_before` is before the year 2200.
- Once an order was asked for, a new severity, date to solve or photo publishes
  `inspections.finding_changed` with how the finding stands now: `number` (one higher
  for every change), `priority`, `solve_before` and every photo. It is said once more when
  the first news of an order arrives, and when an
  order that was reported done goes back to work or some of its news was missed; an
  acceptance and a solving are said again then too. The finding of a person's work sends no photos,
  and its order neither photos nor a place.
- Accepting a finding an order was asked for publishes `inspections.finding_accepted`,
  without the reason, and once more when the first news of an order arrives after that.
- Solving publishes `inspections.finding_solved` with the order and the last version of
  it that was heard of. The first news of a later order replays the solution for its
  history. Only the original check can close the version the checker saw.
- Every 409 of a change carries `code` where the phone must act:
  `already_started`, `still_needed`, `answers_changed`, `finished`,
  `version_changed`, `draft_changed`, `finding_changed`, `newer_answer`,
  `fault_withheld`.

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
