# Work orders API

**Status:** Active reference
**Owner:** Barrels Grenada
**Last updated:** 2026-12-23

[ADR-0067](../adr/0067-airport-operations-modules.md) · #1880

Use an account session and the `X-Barrels-Organisation` header under
`/api/v1/workorders/org`. The organisation needs the `workorders` entitlement.
A missing header gives 400. A non-member, unknown organisation or foreign record
gives 404. A disabled product or missing permission gives 403.

## Roles

An owner or admin can grant another member a role through the organisation team
routes. That power alone gives no maintenance data access. Each operation has
a separate organisation key. There are no API key scopes or default grants.

| Bundle | Access |
| --- | --- |
| `workorders-reporter` | Report a need and receive the new order |
| `workorders-officer` | Also read orders, assets, templates and schedules, start, pause and complete work, tick checks and append comments, time, parts and photos |
| `workorders-manager` | Also assign, cancel, close and reopen orders, maintain assets, create templates and manage schedules |

## Orders

`POST /orders` takes a title and place. Optional fields are description,
priority (urgent, high, normal or low), category, a paired `place_kind` and
`place_id`, `asset_id`, `template_id` and `due_at` (UTC if no offset).
Referencing an asset or copying a template checklist needs the corresponding
read key. The caller is the requester. Numbers start at `WO-YYYY-0001` for
each organisation and Grenada calendar year.

Use `GET /orders` with `status` for a board column, `mine=true` for a personal
assignment, `late=true` for overdue outstanding work, `asset_id` for history,
`number` for an exact match or `q` for a literal case-insensitive search of the
number, title, description and place. Lists accept `page` and `size` and return
`data`, the filtered `count`, `page`, `size` and `total_pages`.

`GET /orders/{order_id}` includes checks, lines and a version starting at 1.
Every order change requires that `version` in the body and returns the updated
detail. Reload on a stale version (409). Invalid moves also return 409.

| Operation relative to the order | From | To |
| --- | --- | --- |
| PATCH the order with either `assigned_to` (active member user id) or `team` | open, assigned (a correction) | assigned |
| POST `/start` | assigned, waiting | in_progress |
| POST `/pause` | in_progress | waiting |
| POST `/complete` | in_progress with all required checks ticked | done |
| POST `/close` | done | closed |
| POST `/reopen` | closed | open, assignment cleared |
| POST `/cancel` | open, assigned, in_progress, waiting | cancelled |

Closed and cancelled orders are locked. Only a manager can reopen a closed order.
The organisation audit retains actor ids and status changes, excluding free text.

- PATCH `/checks/{check_id}` with `done` before completion.
- POST `/comments` with `text`, or `/lines` with positive `minutes` or a `part`
  and positive `quantity`.
- Complete a private `workorder-photo` upload for app `workorders` through
  [storage](contracts.md#operations-photos-and-record-links-adr-0067). POST its
  `file_id` to `/attachments`. Up to 50 distinct photos are allowed per order.
  `GET /api/v1/storage/files/{file_id}` requires `workorders.orders.read`.

## Assets and prevention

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
  comes from the asset. PATCH `/schedules/{schedule_id}` with `active` to pause
  or resume.
- The hourly job runs five minutes past the hour. It creates one order for the
  oldest outstanding date, due at 23:59:59 Grenada time, and advances to the
  first occurrence after today. Monthly dates clamp to the last available day
  and return to the original day when possible. The row lock and unique
  schedule/date pair protect retries.

## Outbox

Enqueue `workorders.open` with the organisation id on the envelope and
`organisation_id`, `source_kind`, `source_id`, `title`, `description`, `place`
and `priority` in the payload. `place` may be empty or null (the order then says
"Not given"). Unknown fields are ignored. A mismatched organisation or invalid payload is
dead-lettered. A disabled product drops the message. Repeat deliveries use the
same organisation, kind and id as a single source. Automatic orders have no
human requester. Attach photos separately through storage.

Each subsequent status change enqueues `workorders.changed` in the same
transaction with the organisation on the envelope and `source_kind`, `source_id`,
`work_order_id`, `number` and `status` in the payload. The source module owns
the consumer. The delivery key includes the order version so resuming work
can report the same status again.
