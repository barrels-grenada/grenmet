# Keys and vehicles

**Status:** Active reference  
**Owner:** Barrels Grenada  
**Last updated:** 2026-12-23

The API lives under `/api/v1/fleet/org`. Use a signed-in member's token and the
`X-Barrels-Organisation` header. Lists take `page` and `size` and return
`data`, `count`, `page`, `size` and `total_pages`. A missing record and a
record from another organisation both return 404.

## Roles

Everybody starts with no rights here; a job, a department or joining gives none.
The owner of the organisation gives a role to a named person, and somebody with
`fleet-team` can do the same for the roles whose permissions they hold. What a key
opens is the one exception: only an owner gives that role, and somebody else has to
give it to the owner. Each permission has a short label (its description) that a
page can show beside a switch, and each refusal says the reason and the next step.

Grant roles through `POST /api/v1/organisations/org/members/{membership_id}/grants`.
Ordinary roles require the grantor to hold the role's permissions and
`fleet.team.manage`. Only an owner using two-step sign-in can grant or revoke
`fleet-key-places`. Nobody may grant themselves a role. Owners and administrators
also need this named grant to see what keys open.

| Role | Work |
| --- | --- |
| `fleet-driver` | Read and check vehicles, report defects, offer keys and answer offers |
| `fleet-keys-officer` | Register keys, read history and record custody, loss and retirement |
| `fleet-key-places` | See what keys open on records the member can read |
| `fleet-workshop` | Read vehicles and defects, request work orders and record repairs |
| `fleet-manager` | Manage keys, vehicles and defects, including releases |
| `fleet-team` | Manage roles within the grantor's own permissions |

`GET /me` gives the signed-in member's account id and the `fleet.*` permissions held
now, so a page shows only the steps they can take. `GET /colleagues` lists the active
members (account id and name) for whoever can sign out or hand over a key. Lists and
single reads of keys and vehicles carry a name beside each account id
(`checked_by_name`, `holder_member_name` and so on); it is null for an account without
a name to show, and in the answer to a step.

## Phone requests

Send a new UUID in `client_key` and a timestamp in `client_time` for each
custody step except retirement, each vehicle check or defect report, and each
block or release. For `accept`, `decline` and `withdraw`, send `client_key`,
`loan_id` and the `offer_id` the key showed. The `client_time` is optional for these three actions. Phone times
must fall in 2020 through 2100. For 60 days after receipt, repeating
the same request returns its original event, check or defect report. A different
actor, action, target or payload under the same key in the organisation returns
409. Timestamps are UTC. Dates use the Grenada calendar.

## Keys

Register a key with `POST /keys`. Give every physical copy its own number of
1 to 40 characters. Capitalisation makes no difference, even after retirement.
The optional `vehicle_id` links a key to a vehicle. `PATCH /keys/{key_id}`
changes the link, note or what the key opens. An unchanged patch adds no history.
Do not write what a key opens in its note. Anyone with `fleet.keys.write` can
update `opens`. The response hides it unless the writer has the separate grant.

A key shows a `custody_id`, which changes each time the key moves: sign-out,
handover, return, loss and recovery. Send it back when returning the key (with the `loan_id`), handing
it over at the desk, or reporting it lost or found. In storage it still shows the
last move. Send null only if the key shows no custody ID. When the key moved meanwhile
the answer is 409. Older clients can still send the `loan_id` for handover or a
loss on a loan, subject to the custody checks. A loss in storage needs the
observed `custody_id` once a custody movement has been recorded. A client that
omits it gets a 409 asking the officer to reopen the key.
A recovery without `custody_id` is refused if the key has more than one loss on record
or the loan differs from the one recorded at the loss. A loan can span multiple
custody changes. A holder can also include `custody_id` when making an offer.
Answering or withdrawing an offer takes the
`loan_id` and the `offer_id`.

- `GET /keys` filters by `status`, `vehicle_id`, `overdue`, `left` and a literal
  number search in `q`. `left=true` includes outstanding keys of former members,
  including deleted accounts.
- `GET /keys/mine` lists keys the caller holds and keys offered to them.
  Any active member can see this list and answer their own offers while the
  product is enabled. A member without a fleet role returns keys at the desk.
  Incoming offers have `offered_to_me` set to true. The holder, the recipient
  and members who can read keys see `offered_to` and `offered_at`.
  `GET /keys/{key_id}` reads one key.
  Only `fleet.key_places.read` holders can see `opens`. Search places with
  `POST /keys/search` and an `opens` field in the body. The search also requires
  key read access. The list ignores an `opens` query parameter.
  `GET /keys/{key_id}/history` returns movements and changes without what the
  key opens. Names and remarks are always null.
- Under `/keys/{key_id}`, post to `sign-out` or `hand-over` with a member's
  `holder_user_id` or both `holder_name` and `holder_company` for a contractor.
  A competing sign-out returns 409 with the current holder.
- When the holder posts to `hand-over` for another member, the response is
  `offered`. Offering and withdrawing need `fleet.keys.hand_over`.
  The recipient must be active.
  Omit `due_back_at`. The colleague gets a bell. The key stays out with the
  first holder, who remains responsible for overdue returns.
- Only the recipient can `POST /keys/{key_id}/accept` or
  `POST /keys/{key_id}/decline`. Acceptance records `handed_over` with the
  new holder and keeps the loan, checkout time, deadline and reminder.
  Declining records `declined` and leaves custody unchanged. Both answers
  clear the offer and notify the first holder. History records the intended
  recipient on `offered`, `declined` and `withdrawn` events.
- The holder can `POST /keys/{key_id}/withdraw` to record `withdrawn` or
  make another offer to replace the current one. Every offer has its own
  `offer_id`, also a second one to the same colleague, so an answer to an
  earlier offer returns 409.
- With `fleet.keys.sign_out`, an officer acts immediately for another holder
  or when handing a key to a contractor. For a direct handover the officer
  can set or clear the deadline. A member receiving the key at the desk
  needs no handover permission and gets a bell. Officers offering their own
  keys to members follow the same confirmation steps as other holders.
- A return, loss or direct handover clears any offer. Tenant events leave it
  in place.
- Post to `take-back`, `lost`, `found` or `retire` to record the next step.
  Loss and retirement require a reason. Only a returned or lost key can retire.
- An outstanding tenant number sets `with_tenant` and prevents sign-out and
  retirement of a key marked as in storage.
  The tenant reader keeps the latest outgoing and return times per item even
  while fleet is disabled. It uses `key_number` and the event time `occurred_at`.
  A return wins a tie.

## Vehicles

Register with `POST /vehicles`. The number stays reserved. Use `GET /vehicles`
with `kind`, `status`, `drive` or `q` for number, name or registration. The
list includes retired vehicles. `GET /vehicles/today` includes all vehicles
in service or blocked. `GET /vehicles/{vehicle_id}` shows the same advice.

A block, retirement, expired licence or insurance, or a failed latest check
today gives `no`. Otherwise a missing check gives `check_first`, and a pass
or minor fault gives `yes`. An empty date has no effect. Overdue service
is a separate flag. A vehicle shows the `release_id` of its last release, and a
check sends back the one it was made against (null when there is none). Only a check
with the present `release_id` counts, whatever the clock of the phone says. All
checks stay in history. Any check can omit `release_id`. An omitted ID
is recorded as null and never satisfies a check after a release. Safety faults in
those checks still block the vehicle.

Use `PATCH /vehicles/{vehicle_id}` to change `name`, `home_place`, `registration`,
`asset_code` or the three dates. The first two must have a value when supplied.
Use null to clear the others. The number and kind stay fixed. The `history`
subroute records one event for each changed detail or date, with its field and the old
and new value, plus blocks, releases and retirement.
An update of a vehicle or a key can name in `seen` what the page showed of every field it
changes. When one of them has another value by then the answer is 409, names the field
and nothing is saved; other fields may have changed. For a caller who may not read what
a key opens, `opens` is replaced without this comparison. Leaving out `seen` saves the fields sent.

Under `/vehicles/{vehicle_id}`, read `check-list` and post to `checks` with
`list_version`, an optional `release_id` and one answer per point. Send the point's `key` and an
`answer` of `ok`, `fault` or `not_applicable`. The last two require a
`remark`. Only optional points can be skipped. Version 1 includes the first-aid
kit. Tractors and other vehicles may lack a windscreen, seat belts, mirrors
or a horn. Trailers may lack brakes or lights. After an update the previous
version also works offline. Confirm a lower odometer reading with
`odometer_corrected`. The comparison uses the latest reading made strictly
before this check. A safety fault always goes on record and blocks the vehicle
even if the odometer went backwards.
`GET` on the same checks route includes every submission. The latest
effective phone time determines today's check, capped at receipt time.
Checks over 48 hours old remain in history without counting for today.

A fault opens one defect per vehicle and point until repaired. Post a manual
report to `defects` with `safety` and `note`. Safety faults block immediately,
even on a late check. If the same point already has an open minor defect,
the safety finding upgrades it in place. The first block reason stands.
`GET /vehicles/{vehicle_id}` of a blocked vehicle answers `release_stop` to somebody who
may release: `open_fault`, `unfinished_order`, `own_repair` or null.
Post to `block` or
`retire` with a reason. Send the current `block_id` with `release`. It identifies
the first blocking event and stays the same through further faults. A stale ID
returns 409. All safety defects must be repaired. Anyone who recorded a repair
of any defect since the last release, or was named as a repairer on its work
order, must leave release to someone else. With Work orders on, Fleet checks
completion history for open minor faults even before the message arrives.
Other people can still release the vehicle. For repaired faults, Fleet confirms
that it has heard the last news of each linked repair
(`work_order.announced_version`). Changes to the details of completed work are no
news, so they leave that confirmation valid. Release holds
the source lock through commit, so an order that goes back to work first stops the
release (409). While Work orders is
switched off, Fleet reads the current assignment under the source lock for each
repaired fault since the last release. The assignee must leave release to someone
else, and the release history records any unfinished order it passed. An order that a
team has, or nobody, then stops nobody. Once Work orders is on again, such an order holds
the next release until it is finished. For a Fleet repair, the repair time counts.
Each work order completion uses its own time, the later of the time the phone gave
and the time the server recorded it.

## Defects and messages

`GET /defects` filters by `open`, `safety` and `vehicle_id`, and gives the words of the
point in `point_label`. Post a note to
`/defects/{defect_id}/repair` to record a repair. The `work-order` subroute
requests an order, including after a refusal or cancellation. Safety defects request one
automatically. When work orders are unavailable a manual request returns
409. A new safety defect still blocks the vehicle and stays `not_asked`.

Each request uses a fresh ID. Its title includes the vehicle number and
point label, for example `Vehicle 3: Brakes`. A manual report uses `Defect`
as the label. The description carries the fault remark or manual report
note. Describe the fault without naming people. The request includes no
holder, reporter or location fields with personal data. The outbox clears
the payload after delivery.
Replies must match the current request and advance its version. A refusal has
no order or version and answers only a pending request. Finishing an
order leaves the defect and vehicle for their own decisions.

An answer names everybody who completed the order and when
(`work_order_repaired_by` and `work_order_repaired_at` show the present one), so the
date is that of the work, in whatever order the messages arrive.

## Daily work

At 11:40 UTC the worker reminds vehicle managers 30 and 7 days before
each entered date and once after it passes. After downtime it sends the most
urgent missed reminder. Changing a date starts its reminders again. Overdue
keys trigger one bell per deadline to the member holder and signing officers.
At 12:10 UTC a separate job removes contractor names and companies from the
loan's history twelve months after return, recovery or retirement of a lost key.
A new loan does not delay this cleanup. The job also clears phone request receipts older than 60 days in batches and logs
how many it removed. The underlying history stays available.
