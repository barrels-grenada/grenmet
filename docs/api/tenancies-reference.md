# Airport tenancies

**Status:** API and Ops screens (`/<org>/tenancies`), issue #1898, [ADR-0067](../adr/0067-airport-operations-modules.md)\
**Owner:** Barrels Grenada  
**Last updated:** 2026-12-24

Use an account session and `X-Barrels-Organisation` under
`/api/v1/tenancies/org`. The organisation must have the `tenancies` entitlement.
Unknown organisations, non-members and foreign record IDs return 404.
Members without the entitlement or the required key receive 403.

## Access

Everybody starts with nothing. The roles are small, none contains another, and a
person can hold several. Each one names everything it gives.

| Role | Gives |
| --- | --- |
| `tenancies-viewer` | See units, companies and tenancies |
| `tenancies-register` | See, add and change units and companies; remove a unit that was never rented |
| `tenancies-contacts` | See companies; see and change their contact people |
| `tenancies-drafter` | See units and companies; draft a tenancy |
| `tenancies-decider` | See tenancies; start them, record notice and end them |
| `tenancies-documents` | See tenancies; open and add their documents |
| `tenancies-document-withdrawal` | See tenancies; open their documents and withdraw a wrong one |
| `tenancies-handovers` | See tenancies, hand-over lists and checks; start a check and record conditions |
| `tenancies-handover-confirmer` | See tenancies and hand-over checks; confirm a check |
| `tenancies-handover-lists` | See and make hand-over lists |
| `tenancies-key-desk` | See tenancies and what is out; hand out, take back and record a loss |
| `tenancies-reminders` | See tenancies; get the reminders |
| `tenancies-person-export` | Export what is held about one person; needs two-step sign-in |

One key covers one kind of action, for example `tenancies.items.issue` ("Can hand out
a key or equipment"). The key desk sees no contacts and no documents.

Every key that opens a record is grant-only: enabling the product gives nobody
access, not even an owner or admin. An organisation owner gives and takes these roles
on the organisation team routes, without holding them, from an account session
that passed two-step sign-in (ADR-0069). Nobody can give a role to themselves, and
the roles an owner gave end when that owner leaves or is demoted.
`tenancies.team.manage` opens no record. There is no default assignment, tenant
sign-in or API key scope.

## Records and lists

`GET /me` answers what the signed-in person may do (`can`) and the name on their
account. Any tenancy role opens it.

Use `page` and `size` on lists. The response includes `data`, the filtered
`count`, `page`, `size` and `total_pages`. Handovers return at most two checks
as a list. Searches use literal, case-insensitive text in `q`.
Use `unit_id` on `GET /units` or `tenant_id` on `GET /tenants` to fetch a selected
record. The page is empty when that ID is absent from the organisation.

- `POST /units` and `PUT /units/{unit_id}` take a code, name, kind, site, place,
  optional `size_m2` and `in_use` (default true). Kinds are office, shop, counter,
  storage, cargo, land and other. Codes are uppercase and unique per organisation.
  `GET /units` searches code, name, site, place and present tenant. The
  `present_tenant` field shows the occupying company today in Grenada.
  A PUT of a unit or company may send the record shown in `seen`. With it, only edited
  fields change, and an edit to a stale field returns 409. Leaving it out replaces the record.
  `DELETE /units/{unit_id}` refuses any tenancy history, even a draft.
- `POST /tenants` and `PUT /tenants/{tenant_id}` take `company_name`, `activity` and
  `active`. `GET /tenants` searches company and activity. No answer here holds a
  contact.
- `GET` and `PUT /tenants/{tenant_id}/contacts` read and replace the contact people
  (name, role, email, phone) with a `revision`. PUT sends the revision that was read;
  409 when the list changed since. An old form can therefore not bring back a person
  who deleted their account. Keep personal details out of free-text notes.
- `POST /leases` and `POST /items` take an optional `Idempotency-Key`: the same request
  sent again by the same person returns 201 with the original ID and
  `Idempotency-Replayed: true`. A drafter without `tenancies.leases.read` gets
  the original draft. Readers get the current record.
- `POST /leases` takes `tenant_id`, `unit_id`, `start_date`, `end_date` and
  `notice_days`. The period must be positive. The notice period is recorded
  for reference. `GET /leases/{tenancy_id}` reads the record.
  `GET /leases` searches company, unit code and unit name. `ending_in_days=60`
  selects end dates up to day 60, including tenancies past their end date that nobody
  closed. Every tenancy answers `insured`. `uninsured=true` finds tenancies without any insurance valid through today.
  Both filters cover active and ending tenancies. `state` selects one status. The list
  and the single record carry `unit_code`, `unit_name` and `company_name`. There are
  no financial fields.

The only moves are POST requests below `/leases/{tenancy_id}`.

| Path | Move | Rule |
| --- | --- | --- |
| `/activate` | draft → active | Active tenant, enabled unit and an end date after today. PostgreSQL excludes overlaps for the same unit. |
| `/notice` | active → ending | Dates remain reserved. |
| `/end` | ending → ended | A nonblank `reason` is required while items are out (neither returned nor lost); otherwise send `{}`. |

Ending records `ended_on`, the date in Grenada. The end date is exclusive. One tenancy can begin the day another ends.
Invalid moves, overlaps and locked changes return 409.

## Documents and reminders

Use the [storage upload flow](contracts.md) with app `tenancies` and purpose
`tenancy-document`. As for incident photos, upload private JPEG, PNG or WebP
images up to 10 MB. Storage strips metadata. A finished upload from this
organisation can be attached once per lease with
`POST /leases/{tenancy_id}/attachments`. Send `file_id`, `kind` (agreement,
insurance or other) and `expiry_date` (required for insurance, at most five years
ahead, 422). List with GET on the same path. Read through
`GET /api/v1/storage/files/{file_id}`. An upload that was never attached is deleted
after a day.

`POST /leases/{tenancy_id}/attachments/{document_id}/withdraw` takes a `reason` and
marks a wrong document as withdrawn. It stays on the list with `withdrawn_at` and
`withdrawn_reason`, counts neither as insurance nor for reminders, and the same file
can then be attached again with the right details.

At 10:15 UTC the worker checks active and ending tenancies and their insurance
against the Grenada calendar and tells the holders of `tenancies-reminders` through Notifications,
once for each of the 60, 30 and 7 day thresholds. After downtime it sends the closest
threshold only, up to 30 days after the end date itself. Only the newest insurance of
a tenancy counts, so a renewed certificate raises no alarm. Each organisation has its
own transaction, so a failure in one does not stop the others; the run then ends as
failed, and the next one sends what is missing. The notification key
holds the tenancy, kind, end date, threshold and recipient, and a row lock serialises
overlapping runs. Recipient preferences apply. The message holds the unit code, the
kind and the date.

## Handover and returns

1. `POST /templates` creates a named template with ordered `lines` of `area`
   and `item`. Select it from `GET /templates`.
2. `POST /handovers` takes `tenancy_id`, `kind` of `move-in` and `template_id`.
   `PUT /handovers/{check_id}` takes the full list of lines in order with a
   condition and optional note for each. If supplied, the `revision` (0 before the
   first save) must match or the API returns 409. Omitting it replaces the
   conditions without comparing revisions. Every save raises `revision` and stores the
   account in `recorded_by`; history shows who saved and when, without the text.
3. `POST /handovers/{check_id}/confirm` takes the `revision` that was read and two
   distinct names, `officer` and `representative`. These are the names recorded for
   both sides: typed text, not signatures. The account that confirms is stored and
   shown in `confirmed_by`, at one UTC time, and the check is locked. 409 when the
   conditions changed since, or when the same account recorded them last.
4. Start `move-out` without a template ID. It copies the confirmed move-in inventory.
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
`POST /items/{item_id}/lost` takes a `reason` and records a loss. The number stays
taken, because the key may still turn up; a key that is found is returned as usual. A
loss publishes no event. `GET /leases/{tenancy_id}/items?outstanding=true`
shows what is still out: neither returned nor lost. `POST /items/{item_id}/return` records the whole
quantity returned at the current UTC time, including after closure. No route changes
or removes a line, and a second return is refused.

## Personal data

Contacts, recorded names, holders, handover lines and all reasons stay out of audit
values, logs and messages; the audit shows that a record changed. Each kind of record
is its own history subject under `/api/v1/audit/{entity_type}/{organisation_id}`, read
with the read key of that kind: `tenancy_unit`, `tenancy_tenant`, `tenancy_contacts`,
`tenancy_tenancy`, `tenancy_document`, `tenancy_template`, `tenancy_handover`,
`tenancy_issued_item` and `tenancy_person` (exports).

`POST /people/export` takes an `email` and returns the contact entries with that
address, and the handovers and items recorded under the same name for that company.
Send the `name` as well to find a person who is no longer a contact; two people can
share a name, so check the result before you pass it on. The export needs a session
that passed two-step sign-in and is audited without the address or the name. Deleting a Barrels account removes the contact entries
with its verified address in every organisation. Names on confirmed handovers and item
lines stay as the organisation's evidence.
