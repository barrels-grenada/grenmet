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
the direction of [ADR-0064](0064-one-ticket-registry-for-all-tickets.md), which made
`printix.ticket` the registry that Events writes into. Slice 5 ("Events integration")
is rewritten as the steps below. The separate `ticketing` product of Option B stays:
pairings, gate sign-in, scan caps, offline rules and retention are unchanged and
stay in `src/ticketing`. Only the ticket list and the admission record move. Option
A's permission-widening objection still holds, so Events organisers gain no scanner
keys; the Scanner reaches Events tickets only through a hook (below), never by
importing Events tables (#2873 module walls). This amendment is the shape only: no
data moves and nothing is deleted until the build children run.

### Shape of the registry (`events.tickets` and `events.admissions`)

All changes are additive or loosen a constraint, so they are safe on a live table.

| Column | Change | Why |
| --- | --- | --- |
| `tickets.source` | new, text, `NOT NULL DEFAULT 'sold'`, check in (`sold`, `comp`, `imported`) | `sold` = paid or free claim through an order; `comp` = issued by an organiser or staff with no payment; `imported` = loaded from CSV, including tickets copied from the Scanner |
| `tickets.printed_number` | new, nullable, unique per listing where not null | the number printed on a paper ticket |
| `tickets.barcode_value` | new, nullable, unique per listing where not null | the value a printed barcode carries; moved tickets keep it unchanged so printed tickets still scan |
| `tickets.order_id`, `tickets.tier_id` | become nullable | comp and imported tickets have no order; check: `source = 'sold'` requires both |
| `tickets.code` | unchanged: random, globally unique, QR token `BT1.<code>.<hmac>` | the Events QR keeps working. Moved tickets get a fresh `code`; their old value lives in `barcode_value`, so no printed code is lost and none can collide across events |
| `admissions.gate`, `admissions.pairing_id` | new, nullable | the Scanner records which gate and pairing admitted |
| `admissions.admitted_by` | becomes nullable; check: `admitted_by` or `pairing_id` is set | a pairing is not a user |

Statuses stay `valid`, `cancelled` (Scanner `void` maps to `cancelled`, and
`cancelled_at` is set). Admission stays once per ticket: unique `admissions.ticket_id`,
written by `INSERT ... ON CONFLICT DO NOTHING RETURNING` (or the existing locked row),
never read-then-write. Scan resolution order: `(listing_id, barcode_value)`, then the
`BT1.` QR token, then (typed numbers only, per pairing flag) `printed_number`. A value
from another event is `unknown`, as today. `scan_log` stays in `ticketing` (it belongs
to pairings) and gains a nullable `events_ticket_id` (no cross-schema FK; checked in
the hook), populated for new scans and by the copy for old ones.

### Event mapping

A `ticketing.event` becomes tickets of one `events.listings` row. Add nullable
`ticketing.event.listing_id` (additive). The copy needs it set; an admin or the copy
script sets it for each event that has tickets. A ticketing event that has no Events
listing is mapped by an admin first (create the listing, or choose one); it is never
guessed, and an unmapped event is skipped and reported, not dropped. Organiser
ownership is already aligned: `ticketing.event.organisation_id` equals the listing's
organisation.

### The hook (module walls, #2873)

`src/events/door_hooks.py` exposes the only entry points `ticketing` may call:
`resolve_ticket(listing_id, value, typed)`, `admit(ticket_id, pairing_id, gate,
scanned_at)`, `list_offline_tickets(listing_id)`, `export_rows(listing_id)`, plus
`create_comp`/`import_rows` for Events. `ticketing` imports the hook, not
`events.models`. Outcomes and error codes (`admitted`, `already_admitted`, `void`,
`unknown`, `event_closed`) do not change, so the phone app and its API contract stay
as they are. Events' own door admission and the Scanner write the same `admissions`
row, so a ticket admitted by either shows as admitted in both.

### Moving existing tickets (build child, one-off and re-runnable)

1. Expand (additive migration): the columns above and `ticketing.event.listing_id`.
2. Copy per mapped event, in one transaction, idempotent on
   `(listing_id, barcode_value)`: insert `source='imported'`, keep `printed_number`
   and `barcode_value`, map `void` to `cancelled`, and if `admitted_at` is set insert
   the admission with the original `admitted_at`, `gate` and `pairing_id`. Re-point
   `scan_log.events_ticket_id` by ticket id. The old rows are not touched.
3. Verify: per event, ticket count, admitted count and the set of barcodes match; a
   printed ticket and an admitted ticket are scanned through the hook in a test.
4. Switch per event (a flag on `ticketing.event`): scans, offline list, export and
   pairing read Events through the hook. Rollback is flipping the flag back; the old
   rows are still there and any admission made meanwhile is copied back by the same
   script run in reverse for that event.
5. Retire: only after every event is switched and verified, and with owner approval
   on a release night, the Scanner's `ticket` table is archived and dropped (the
   destructive step, with C1/C2, not part of this amendment). The owner's rule from
   6 Dec holds: existing Scanner data is kept until then.

### Offline copy and sync back

The phone's offline list is `list_offline_tickets`: the same keyed HMAC of
`barcode_value` per pairing, so no barcode leaves the server. The 12-character
minimum and the "differs from the printed number" rule apply to `barcode_value`; a
QR-token-only ticket (a sold one) is offered offline by the hash of its `BT1` token.
Sync back (`offline-admissions`) goes through `admit`: the first writer wins on the
unique `ticket_id`; a late offline row for a ticket already admitted, by another
gate or by the Events door, is an `offline_conflict` in the scan log and the summary,
exactly as now. The close-time rule uses the listing's end and the event's
`closed_at`. `client_ref` keeps idempotency in `scan_log`. An old phone build keeps
working because the routes and payloads do not change.

### Build children (not in this amendment)

Expand migration and models; hook plus Scanner switch behind the per-event flag; Events
CSV import and comp tickets; one-off copy script; journey test for a sold and an
imported ticket (second scan refused for both); retirement (owner-approved).
