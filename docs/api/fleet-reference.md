# Keys and vehicles

The API lives under `/api/v1/fleet/org`. Use a signed-in member's token and the
`X-Barrels-Organisation` header. Lists take `page` and `size` and return
`data`, `count`, `page`, `size` and `total_pages`. A missing record and a
record from another organisation both return 404.

## Roles

Grant roles through `POST /api/v1/organisations/org/members/{membership_id}/grants`.
The grantor needs the permissions in the role and `fleet.team.manage`.

| Role | Work |
| --- | --- |
| `fleet-driver` | Read and check vehicles, report defects, see and pass on own keys |
| `fleet-keys-officer` | Register keys, see what they open, read history and record custody, loss and retirement |
| `fleet-workshop` | Read vehicles and defects, request work orders and record repairs |
| `fleet-manager` | All operational actions, including reading places and releasing vehicles |
| `fleet-team` | Manage roles within the grantor's own permissions |

## Phone requests

Send a new UUID in `client_key` and a timestamp in `client_time` for each
custody step except retirement, each vehicle check or defect report, and each
block or release. Repeating the same request returns its original event,
check or defect report. A different actor, action, target or payload under
the same key in the organisation returns 409. Timestamps are UTC. Dates use
the Grenada calendar.

## Keys

Register a key with `POST /keys`. Give every physical copy its own number of
1 to 40 characters. Capitalisation makes no difference, even after retirement.
The optional `vehicle_id` links a key to a vehicle. `PATCH /keys/{key_id}`
changes the link, note or what the key opens.

- `GET /keys` filters by `status`, `vehicle_id`, `overdue`, `left` and a literal
  number search in `q`. `left=true` includes outstanding keys of former members,
  including deleted accounts. Account holders are identified by user ID alone.
- `GET /keys/mine` lists the caller's keys. `GET /keys/{key_id}` reads one key.
  Only `fleet.key_places.read` holders can see `opens`. Search places with
  `POST /keys/search` and an `opens` field in the body. The search also requires
  key read access. The list ignores an `opens` query parameter.
  `GET /keys/{key_id}/history` omits the `opens` field for everyone.
- Under `/keys/{key_id}`, post to `sign-out` or `hand-over` with a member's
  `holder_user_id` or both `holder_name` and `holder_company` for a contractor.
  A holder may pass a key to another active member and must omit `due_back_at`.
  Only someone with `fleet.keys.sign_out` may choose a contractor, set or clear
  the deadline, or act for another holder. Handovers preserve checkout time and
  any omitted deadline. A new member holder gets a bell. A competing sign-out
  returns 409 with the current holder.
- Post to `take-back`, `lost`, `found` or `retire` to record the next step.
  Loss and retirement require a reason. Only a returned or lost key can retire.
- An outstanding tenant number sets `with_tenant` and prevents sign-out.
  The tenant reader keeps the latest outgoing and return times per item even
  while fleet is disabled. A return wins a tie.

## Vehicles

Register with `POST /vehicles`. The number stays reserved. Use `GET /vehicles`
with `kind`, `status`, `drive` or `q` for number, name or registration. The
list includes retired vehicles. `GET /vehicles/today` includes all vehicles
in service or blocked. `GET /vehicles/{vehicle_id}` shows the same advice.

A block, retirement, expired licence or insurance, or a failed latest check
today gives `no`. Otherwise a missing check gives `check_first`, and a pass
or minor fault gives `yes`. An empty date has no effect. Overdue service
is a separate flag. When the latest check failed before the last release,
based on server receipt time, it counts as missing. The vehicle needs a fresh
check even if an earlier check passed. The original checks stay in history.

Use `PATCH /vehicles/{vehicle_id}` to change `name`, `home_place`, `registration`,
`asset_code` or the three dates. The first two must have a value when supplied.
Use null to clear the others. The number and kind stay fixed. The `history`
subroute records one `changed` event without values for detail edits, plus
old and new values for each changed date, blocks, releases and retirement.

Under `/vehicles/{vehicle_id}`, read `check-list` and post to `checks` with
`list_version` and one answer per point. Send the point's `key` and an
`answer` of `ok`, `fault` or `not_applicable`. The last two require a
`remark`. Only optional points can be skipped. Version 1 includes the first-aid
kit. Tractors and other vehicles may lack a windscreen, seat belts, mirrors
or a horn. Trailers may lack brakes or lights. After an update the previous
version also works offline. Confirm a lower odometer reading with
`odometer_corrected`. The comparison uses the latest reading by effective
time and skips checks with no reading. A correction becomes the new baseline.
`GET` on the same checks route includes every submission. The latest
effective phone time determines today's check, capped at receipt time.
Checks over 48 hours old remain in history without counting for today.

A fault opens one defect per vehicle and point until repaired. Post a manual
report to `defects` with `safety` and `note`. Safety faults block immediately,
even on a late check. If the same point already has an open minor defect,
the safety finding upgrades it in place. The first block reason stands.
Post to `block` or
`retire` with a reason. A `release` requires all safety defects repaired and
a person who recorded none of those repairs since the last release.

## Defects and messages

`GET /defects` filters by `open`, `safety` and `vehicle_id`. Post a note to
`/defects/{defect_id}/repair` to record a repair. The `work-order` subroute
requests an order, including after a refusal. Safety defects request one
automatically. When work orders are unavailable a manual request returns
409. A new safety defect still blocks the vehicle and stays `not_asked`.

Each request uses a fresh ID. Its title includes the vehicle number and
point label, for example `Vehicle 3: Brakes`. A manual report uses `Defect`
as the label. The description carries the fault remark or manual report
note. Describe the fault without naming people. The request includes no
holder, reporter or location fields with personal data. The outbox clears
the payload after delivery.
Replies must match the current request and advance its version. Finishing an
order leaves the defect and vehicle for their own decisions.

The readers for `tenancies.key_handed_out`, `tenancies.key_taken_back` and
`workorders.order_changed` await their publishers' event declarations.
Their registration lines are in `src/fleet/register.py`.

## Daily work

At 11:40 UTC the worker reminds vehicle managers 30 and 7 days before
each entered date and once after it passes. After downtime it sends the most
urgent missed reminder. Changing a date starts its reminders again. Overdue
keys trigger one bell per deadline to the member holder and signing officers.
At 12:10 UTC a separate job removes contractor names and companies from the
loan's history twelve months after return, recovery or retirement of a lost key.
