# Airport tenancies

**Status:** API only, issue #1898, [ADR-0067](../adr/0067-airport-operations-modules.md)  
**Owner:** Barrels Grenada  
**Last updated:** 2026-12-23

Use an account session and `X-Barrels-Organisation` under
`/api/v1/tenancies/org`. The organisation must have the `tenancies` entitlement.
Unknown organisations, non-members and foreign record IDs return 404.
Members without the entitlement or the required key receive 403.

## Access

| Explicit role | Access |
| --- | --- |
| `tenancies-reader` | Read units, companies and contacts, leases, documents, templates, checks and items |
| `tenancies-officer` | Reader access plus unit and company edits, drafting, document uploads, handovers, item issues and returns, and reminders |
| `tenancies-manager` | Officer access plus deleting unused units, creating templates, lifecycle decisions and exporting a contact's data |

Every key that opens a record is grant-only: enabling the product gives nobody
access, not even an owner or admin. An organisation owner gives and takes these roles
on the organisation team routes, without holding them, from an account session
that passed two-step sign-in (ADR-0069). Nobody can give a role to themselves, and
the roles an owner gave end when that owner leaves or is demoted.
`tenancies.team.manage` opens no record. There is no default assignment, tenant
sign-in or API key scope.

## Records and lists

Use `page` and `size` on lists. The response includes `data`, the filtered
`count`, `page`, `size` and `total_pages`. Handovers return at most two checks
as a list. Searches use literal, case-insensitive text in `q`.

- `POST /units` and `PUT /units/{unit_id}` take a code, name, kind, site, place,
  optional `size_m2` and `in_use` (default true). Kinds are office, shop, counter,
  storage, cargo, land and other. Codes are uppercase and unique per organisation.
  `GET /units` searches code, name, site, place and present tenant. The
  `present_tenant` field shows the occupying company today in Grenada.
  `DELETE /units/{unit_id}` refuses any tenancy history, even a draft.
- `POST /tenants` and `PUT /tenants/{tenant_id}` take `company_name`, `activity`,
  `active` and a list of contacts with name, role, email and phone. PUT replaces
  the record, including contacts. `GET /tenants` searches company and activity.
  Contacts stay local to this domain. History records a contact revision counter
  and excludes the values. Keep personal details out of free-text notes.
- `POST /leases` takes `tenant_id`, `unit_id`, `start_date`, `end_date` and
  `notice_days`. The period must be positive. The notice period is recorded
  for reference. `GET /leases/{tenancy_id}` reads the record.
  `GET /leases` searches company, unit code and unit name. `ending_in_days=60`
  selects end dates up to day 60, including tenancies past their end date that nobody
  closed. `uninsured=true` finds tenancies without any insurance valid through today.
  Both filters cover active and ending tenancies. `state` selects one status. The list
  and the single record carry `unit_code`, `unit_name` and `company_name`. There are
  no financial fields.

The only moves are POST requests below `/leases/{tenancy_id}`.

| Path | Move | Rule |
| --- | --- | --- |
| `/activate` | draft → active | Active tenant and enabled unit. PostgreSQL excludes overlaps for the same unit. |
| `/notice` | active → ending | Dates remain reserved. |
| `/end` | ending → ended | A nonblank `reason` is required with outstanding items; otherwise send `{}`. |

Ending records `ended_on`, the date in Grenada. The end date is exclusive. One tenancy can begin the day another ends.
Invalid moves, overlaps and locked changes return 409.

## Documents and reminders

Use the [storage upload flow](contracts.md) with app `tenancies` and purpose
`tenancy-document`. As for incident photos, upload private JPEG, PNG or WebP
images up to 10 MB. Storage strips metadata. A finished upload from this
organisation can be attached once per lease with
`POST /leases/{tenancy_id}/attachments`. Send `file_id`, `kind` (agreement,
insurance or other) and `expiry_date` (required for insurance).
List with GET on the same path. Read through `GET /api/v1/storage/files/{file_id}`.

At 10:15 UTC the worker checks active and ending tenancies and their insurance
against the Grenada calendar and tells officers and managers through Notifications,
once for each of the 60, 30 and 7 day thresholds. After downtime it sends the closest
threshold only, up to 30 days after the end date itself. Only the newest insurance of
a tenancy counts, so a renewed certificate raises no alarm. The notification key
holds the tenancy, kind, end date, threshold and recipient, and a row lock serialises
overlapping runs. Recipient preferences apply. The message holds the unit code, the
kind and the date.

## Handover and returns

1. `POST /templates` creates a named template with ordered `lines` of `area`
   and `item`. Select it from `GET /templates`.
2. `POST /handovers` takes `tenancy_id`, `kind` of `move-in` and `template_id`.
   `PUT /handovers/{check_id}` takes the full list of lines in order with a
   condition and optional note for each.
3. `POST /handovers/{check_id}/confirm` records two distinct names, `officer`
   and `representative`, together at one UTC time. This locks the check.
4. Start `move-out` without a template ID. It copies the signed move-in inventory.
   `GET /leases/{tenancy_id}/handovers` shows the previous condition and note
   and whether either changed.

`POST /items` records `tenancy_id`, `kind` (key or equipment), `number`,
`description`, `quantity` (default 1) and `issued_to` at the current UTC time. A key
needs its number; numbered items go out one at a time. The database allows a number
out once per organisation, whatever its spelling in capitals, so a key never has two
holders (409). Give every copy of a key its own number.
Issuing and returning a key publish the [integration events](integration-events.md)
`tenancies.key_handed_out` and `tenancies.key_taken_back` in the same transaction,
with `item_id`, `key_number`, `tenancy_id` and the time of the step. `item_id` is one
hand-over: the same key going out again has a new one. They carry no names and no
description, and equipment is not reported.
 `GET /leases/{tenancy_id}/items?outstanding=true`
shows what is still out. `POST /items/{item_id}/return` records the whole
quantity returned at the current UTC time, including after closure. No route changes
or removes a line, and a second return is refused.

## Personal data

Contacts, signatures, holders, handover lines and the end reason stay out of audit
values, logs and messages; the audit shows that a record changed. `POST
/people/export` takes an `email` and returns the contact entries with that address,
and the handovers signed and items held under the same name for that tenant. It is
audited without the address. Deleting a Barrels account removes the contact entries
with its verified address in every organisation. Names on signed handovers and item
lines stay as the organisation's evidence.
