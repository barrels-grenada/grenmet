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
