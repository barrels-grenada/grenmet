# ADR-0076: Barrels Events Scanner replaces Printix

## Status

Accepted 6 Dec 2026 (owner decisions on issue #2851). This record is slice 0.
Slice 1 is built (PR #2860: `src/ticketing`, `/ticketing/*` routes with hidden
`/printix/*` aliases, keys and roles, migrations E1 and D1); the phone app folder
(`apps/pwa/printix`), the schema move (C1) and the cleanup (C2) are not done
(checked 11 Dec 2026). It amends [ADR-0060](0060-printix-ticket-registry-and-pairing-auth.md),
[ADR-0061](0061-browser-only-app-sign-in.md) and
[ADR-0064](0064-one-ticket-registry-for-all-tickets.md): their behaviour stands,
only the names and the compatibility rules below change.

## Context

The client the ticket scanner was built with no longer needs the software, so the
Printix brand is retired. The scanner, the ticket registry and all existing data are
owned and operated by Barrels Grenada and stay. The scanner becomes part of Barrels
Events, with the same pairing sign-in, scan caps, offline rules and retention as
before. The 26 Dec event is cancelled (#2538 closed). The address `scan.barrels.gd`
does not change.

## Evidence and options

- ADR-0064 already names `ticketing` as the brand-neutral target for the registry.
- Option A, fold the scanner into `events.*`: every Events organisation owner would
  gain scanner permission keys implicitly (permission widening), and the scanner's
  strict sign-in rules (authenticator, 12 hour session cap) would reach ordinary
  Events buyers. Rejected.
- Option B, a separate `ticketing` product that Events integrates with: keeps
  permissions and sign-in rules separate and costs one rename. Chosen.
- Option C, keep the Printix names internally and change only the visible words:
  leaves a retired brand in code, schema and keys for good. Rejected.

## Decision

1. The scanner and registry are a separate product named `ticketing`. People see
   "Barrels Events Scanner" (home screen label: "Scanner").
2. Target names:

| Item | Now | Target |
| --- | --- | --- |
| Name people see | Printix Scanner | Barrels Events Scanner |
| API module, routes, tags | `src/printix`, `/printix/...` | `src/ticketing`, `/ticketing/...` |
| Database schema | `printix` | `ticketing` (tables keep their names) |
| Permission keys | `printix.*`, `app.printix.access` | `ticketing.*`, `app.ticketing.access` |
| Roles | `printix-member`, `printix-organiser`, `printix-gate-lead` | `ticketing-*` (labels unchanged) |
| Sign-in app, env | `printix`, `PRINTIX_APP_URL` | `ticketing`, `TICKETING_APP_URL` (old name read for a while) |
| Phone app | `apps/pwa/printix` | `apps/pwa/events-scanner` |
| Pages, catalogue | `printix-scanner` | `events-scanner` (and `-staging`) |
| Address | `scan.barrels.gd` | unchanged |

3. Compatibility rules:
   - The old `/printix/public|org|me|admin/*` routes stay as hidden deprecated
     aliases that send `Deprecation` and `Sunset` headers, so cached phone builds and
     paired gate phones keep working. Pairing secrets stay valid. Each alias runs
     the same handler and checks the renamed `ticketing.*` keys; there is no
     fallback to the old `printix.*` keys. Slice 1 tests this for every alias.
   - Permission keys, role names, role grants and organisation app keys are renamed in
     place by a data migration. Role links use ids, so holders keep access. Organisers
     sign in again once, because `printix` sessions are revoked.
   - The new phone build moves the old storage key and the `printix-offline` queue
     once. The manifest id is unchanged, so installed apps survive.
   - `PRINTIX_APP_URL` is still read, after `TICKETING_APP_URL`, until the sunset.
4. Audit rows are append-only and keep their `printix_*` labels. The audit registry
   reads both names and shows the new name to people. No audit row is rewritten.
5. Client organisation step: the events held by the former client organisation move
   to the Barrels organisation, and that organisation's scanner access is switched
   off. The organisation is suspended, never deleted. This is a one-off admin action
   or a private script, not a committed migration, and no client name appears in
   this repository.

## Migrations (expand, then contract)

- **E1**, additive: `CREATE SCHEMA ticketing`.
- **D1**, data change: rename permission keys, role names, role grant
  keys and organisation app keys; revoke `printix` sessions.
  The renames can be reversed by a down migration; the session revocation cannot
  (organisers sign in again). D1 is a data-changing migration, so it ships only on
  an owner-approved release night after the backup gate (`docs/scrum.md` rule 4).
- **C1**, destructive: move the four tables to `ticketing` and recreate
  `printix.<table>` as updatable views for the rollout. At least 7 days after E1.
  Needs owner approval on a release night, after the backup gate.
- **C2**, destructive: drop the views and the `printix` schema. At least two
  releases after C1 and 14 days with no `/printix/*` traffic. Needs owner approval
  on a release night.

## Slice order

0. This ADR and the AGENTS.md map (owner-merge).
1. API rename, aliases, keys and roles, E1, D1, client regeneration.
2. Words people see and device data moves, after slice 1 is in production.
3. Phone app folder and package rename (owner-merge).
4. Docs and operations (env, compose, runbooks).
5. Events integration, re-checked against dev first.
6. Schema move C1 (release approval).
7. Cleanup C2 (release approval).

Sunset rule: the `/printix/*` aliases, the `PRINTIX_APP_URL` fallback and the old
storage-key reader are removed only with C2, once the 14 days with no alias traffic
are shown. If production has no live pairings and no live `printix` sessions when
slice 1 starts, the owner may approve a shorter sunset, recorded on #2851.

## Consequences

- One brand in code, schema, keys and screens once C2 lands; until then the old names
  exist only as hidden aliases and views.
- Slice 1 is high risk (routes, keys and sessions change together); slices 6 and 7
  are destructive and wait for the owner.
- The instruction map in `AGENTS.md` keeps naming `printix` paths until each slice
  moves them.
- Cloudflare Pages projects cannot be renamed, so `events-scanner` and
  `events-scanner-staging` are new projects and `scan.barrels.gd` moves to the new
  one; the old project is deleted later. These are owner actions.

## Amendment 1 (14 Dec 2026, #3786, child of #3242): Events owns the one ticket list

Owner decision on #3000 (9 Dec 2026): one ticket list per event, owned by Events;
the Events Scanner reads and scans it and keeps no list of its own. This reverses
[ADR-0064](0064-one-ticket-registry-for-all-tickets.md), which made `printix.ticket`
the registry that Events writes into; ADR-0064 is superseded for the registry
direction. The design is the architect's of 9 Dec 2026 on #3242, followed here without
change except where "Differences" says so. The separate `ticketing` product of Option B
stays: pairings, gate sign-in, scan caps, offline rules, scan log, exports and
analytics are unchanged and stay in `src/ticketing`. Option A's permission-widening
objection still holds: Events organisers gain no scanner keys. Slice 5 ("Events
integration") is replaced by the slices below. This amendment is shape only: no data
moves, nothing is deleted, no migration.

### Boundary (ADR-0077)

`events` and `ticketing` are both product modules, and ADR-0077 forbids one product
module importing another (`module_layers.py`, `test_module_boundaries`). So there is no
`events.door_hooks` imported by `ticketing`. Instead a small platform module
`src/admissions` defines a `DoorLedger` protocol and a registry; Events registers the
provider, the same pattern as the rewards reader, and `ticketing` calls the registry.
Functions: describe, lookup, admit, counts, arrivals, snapshot, references, import,
list, void, ensure_listing, import_legacy. `admit` takes the row lock and inserts on
conflict; the loser gets `already_admitted` with the first time and gate. The #2873
module walls are enforced by ADR-0077's layer test; the `admissions` module must pass
it. **Creating `src/admissions` (slice 1) is a new platform module and is
owner-merge.**

Hook outputs carry no buyer personal data: no `user_id`, no order, name, email or phone.
`lookup`, `snapshot`, `list` and the export rows return ticket id, printed number,
status, source, tier label and admission time and gate only; barcodes leave only as
the keyed offline hashes already used today.

### Model (Events side)

- `tickets.source`: `sold`, `comp`, `imported` (`NOT NULL DEFAULT 'sold'`).
- `tickets.external_code`: the printed barcode, unique per listing where not null.
- `tickets.printed_number`: nullable, unique per listing where not null.
- Ticket status gains `void` (an imported ticket the organiser voided; distinct from
  `cancelled`, which refunds).
- Tiers gain `kind`. Each import is one zero-total order (`channel='import'`, file hash
  as idempotency key), so `order_id` and `tier_id` stay NOT NULL.
- `admissions` gains gate, device and recorded time. Admission stays once per ticket
  (unique `ticket_id`).
- `tickets.code` and the `BT1.<code>.<hmac>` QR token are unchanged.

Ticketing keeps its door table (`event`, to be renamed in the schema move) and adds
`listing_id` and `ledger` (`registry` or `events`), default `registry`. `printix.ticket`
retires.

### Organisation match

A door and its listing must belong to the same organisation:
`ticketing.event.organisation_id` must equal the listing's organisation. It is checked
when the door is mapped to a listing (`ensure_listing` or an admin choice) and again on
every `DoorLedger` call. If either side is NULL the call is refused. Scanner-only doors
(NULL organisation) are assigned the Barrels organisation's organiser by an admin before
mapping, never guessed; admin-made events attach to the Barrels organisation.

### Moving existing tickets (slice 5)

Per door, as an audited admin route with a dry run, rehearsed on staging:

1. `ensure_listing`: an unlisted, not-on-sale Events listing for the door.
2. Copy: tickets with their **ids**, barcodes (`external_code`), printed numbers, void
   state and first admission, idempotent on `(listing_id, external_code)`. Old rows are
   not touched and `printix.ticket` stays frozen until slice 6.
3. Switch, **in one transaction under the door row lock**: re-copy admissions made since
   step 2 (the delta, by ticket id), verify counts and barcode sets match, then set
   `ledger='events'`. Because scans on that door wait on the same row lock, no
   admission can fall between copy and switch, and a ticket admitted in that gap is
   carried over, so it cannot be admitted twice.
4. Rollback per door, in one transaction under the same lock: copy admissions made
   since the switch back to `printix.ticket`, then set `ledger='registry'`.

Offline: the phone's list is `snapshot`, the same keyed HMAC of the barcode per
pairing, with the existing 12-character and differs-from-number rules. Sync back
(`offline-admissions`) goes through `admit`: first writer wins on the unique
`ticket_id`; a late offline row for a ticket admitted elsewhere (another gate or the
Events door console) is an `offline_conflict`, as today. Close-time rules, `client_ref`
idempotency and the phone app's paths, payloads and outcome codes are unchanged (the
scan result gains optional fields only). Old phone builds keep working.

### Slices and approvals

| # | Slice | Merge |
| --- | --- | --- |
| 1 | `admissions` platform module, registry, fake provider, tests | **owner-merge (new module)** |
| 2 | Events expand migration and provider; race tests | agent |
| 3 | Ticketing expand migration; scan, offline, summary, export branch on `ledger` | agent |
| 4 | Import, list, void, create through the hook; Events web client | agent |
| 5 | Move and switch route; staging rehearsal; **production copy and switch** | **owner approves and runs production, on a release night after the backup gate, after a production count of open doors with unadmitted tickets** |
| 6 | Drop `printix.ticket`, at least 7 days after every door is switched | owner-approved deletion |
| 7 | Comp issuance in Events | agent |

The owner's rule of 6 Dec holds: existing Scanner data is kept until slice 6.

### Differences from the 9 Dec design

None in the model, move or boundary. Clarifications added here: the delta re-copy inside
the switch transaction is spelled out; organisation match is required at mapping and on
every call; hook outputs carry no personal data; approvals are listed for slices 1, 5
and 6. Kept from the design on purpose: ticket ids are preserved (so `scan_log`
references and audit history stay valid), imported voids use a `void` status, and
Scanner-only doors get an unlisted listing.

## Amendment 2 (15 Dec 2026, owner decision): Scan is a companion tool, not an advertised app

Scan (`scan.barrels.gd`, the former Printix and Events Scanner) is not a catalogue app.
It is a companion tool that host apps open for a job: Events door check-in now, Shop
Keeper and Salesbus point of sale later, invoice and receipt capture last. It keeps its
catalogue record (so the install guardrails and the phone app keep working) but is never
listed in the launcher grid, the barrels.gd store or any category. A person finds it
because a host app opened it. This amends nothing in the model, boundary or migration
slices above.

**This amendment supersedes decision 1 and the title.** People no longer see "Barrels
Events Scanner" (home screen label "Scanner"); the tool is called **Scan**. The ADR title
and decision 1 stay as history. The `ticketing` product, its names and the rest of the
decisions are unchanged.

Stories: #4001 (shared scan engine), #4002 (scan job and grant link), #4003 (volunteer
invite link), #4004 (offline ticket list and sync).

### Shape

- One separate Scan PWA, plus a shared scanning engine in `packages/pwa-kit`. Host apps
  do not embed a scanner of their own.
- A **Scan job** is the unit of work. The host app creates the job (an Events door, a
  till session, later a capture batch) and opens Scan with a **single-use grant link**.
  The grant carries no personal data and expires quickly.
- **Offline first.** The device downloads a signed ticket list for the job, queues scans
  and syncs later. A ticket scanned on two devices while offline is flagged openly as a
  possible duplicate, never hidden and never silently admitted twice.
- **Signed QR tokens** let a ticket be checked on the device with no network (the
  `BT1.<code>.<hmac>` token stays). Rotating codes come later as a "protected event"
  option, not in this slice.

### Access tiers

1. **A Barrels account with a role (the default).** Signing in is through the one front
   door of ADR-0086; the grant link only selects the job.
2. **A volunteer invite link**, bound to one event and one device. It expires after the
   event and the organiser can revoke it in one tap. It can only scan and search guests.
   It can never export the list, message guests or edit the event; the API refuses each
   of these for a volunteer grant, not just the screens.
3. **Later: device pairing plus a staff PIN** for shop tills. Out of scope here; the
   pairing-code model of ADR-0060 is the starting point.

### Consequences

- The app catalogue gains a `companion` flag; companion records are left out of every
  listing and found only by id. The launcher shows a Scan tile only to people who joined
  it, never as an advertised app.
- User-facing copy must not present Scan as a standalone Barrels product ("Download Barrels
  Scan"); it says what the tool does for the host app ("Open Scan to check guests in").
  ADR-0087 decision 5 also rules out a "Barrels X" name for it, so the title "Barrels Scan"
  proposed in #3946 must be reworded to "Scan" (the installed app name and the catalogue
  display name stay equal, because a guardrail compares them).
- The Printix catalogue id and the `ticketing` registry key are unchanged (ADR-0072, Consequences, forbids renaming catalogue ids that have notify lists).
