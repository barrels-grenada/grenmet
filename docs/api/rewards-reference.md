# Rewards reference

**Status:** Active reference  
**Owner:** Barrels platform (Barrels ID rewards, U1-U4); not a GAA/GMS module  
**Last updated:** 2026-12-19

How the rewards domain works, moved unchanged out of `apps/api/fastapi/src/rewards/AGENTS.md` so
agents load it only when they work on that area. The AGENTS.md file keeps the rules in
short form and says which section to read. Paths without a folder are files in
`apps/api/fastapi/src/rewards/`; `tests/...` is under `apps/api/fastapi/`. Keep this file
current in the PR that changes the behaviour.

## Ledger, redemption and permissions

- Organisation routes (`/rewards/programs`, `/rewards/redemptions/confirm`) require the `rewards` entitlement (`require_org_app`, PF1). Migration `orgsites20261020` granted it to every organisation that had a programme; tests use `make_org(..., apps=("rewards",))`.
- Tables in the `rewards` schema of the main database (migration `rewards20261018`, `rewards` is in `TRACKED_SCHEMAS` (`src/model_registry.py`)): `program` (organisation-funded stamp card: `stamps_required`, `reward_description`, `qualifying_source_type`, optional lifetime `max_redemptions_per_account`), `entry` (the ledger), `review_flag`.
- **Ledger (`entry`) is append-only.** A trigger rejects DELETE and any UPDATE that touches a column other than `status`, `settled_at`, `settled_by_user_id`, and never reopens a `reversed` entry. `amount` is signed (earn/credit +, redeem/debit -); balances are always SUMs in SQL (`service.cards`, `_available`), never stored. `balance` = confirmed + reversed entries (a reversal nets the original out); `pending` = unconfirmed earns (not spendable); `available` = balance minus stamps held by an open (pending) redemption. Test cleanup (`tests/conftest.py`) disables the trigger inside its own transaction.
- **Uniqueness:** `transaction_ref` is unique (`earn:<program>:<source_type>:<source_id>`, `reverse:<entry>`, `redeem:<uuid>`, `adjust:<uuid>`), plus a partial unique index per `(program, source_type, source_id)` for earns, so a repeated check-in or replayed sync credits nothing. A reversed source cannot be credited again.
- **Reversal:** `service.reverse_for_source(session, source_type, source_id)` appends a negating `reverse` entry per earn and marks the original `reversed`; idempotent; service functions flush, the caller commits. The entry status moves (confirm from pending; reverse from pending or confirmed; reversed is final) are declared in `transitions.py` and every status write goes through `move_entry`.
- **Redemption:** the customer holds a card's stamps behind an 8-character one-time code (`POST /rewards/me/redemptions`, pending debit); staff of the funding organisation confirm it (`POST /rewards/redemptions/confirm`, `OrgContext`, other organisations' codes answer 404); the customer may cancel an open one. Limits: full card required, one open redemption per card, optional lifetime cap, paused programmes refuse. Per account+programme work is serialised with `pg_advisory_xact_lock`. Account deletion is anonymisation (#1375, ADR-0058): `cancel_open_redemptions` cancels an account's open codes, and the ledger rows stay under the anonymous account id (never delete them).
- **Velocity flag:** more than `REWARDS_VELOCITY_MAX_EARNS` (10) earns in `REWARDS_VELOCITY_WINDOW_MINUTES` (60) opens one `review_flag` per account (entries are kept). Reviewed through `/rewards/admin/flags`.
- **Adjustments:** `POST /rewards/admin/adjustments` needs `rewards.manage` (superusers pass); reason required; cannot take a card below zero. Every ledger/programme/flag write is audited by the flush listener (`audit.py`): ledger and flags under the `rewards_account` subject (readable with `rewards.manage`), programmes under `rewards_program` (also that organisation's admins/owners).

### Badges and account page

- **Badges (U4, `badges.py`):** `GET /rewards/me/badges` derives verified organiser (active membership in an organisation with `verified_at`), verified attendee (an admission on one of the person's tickets) and verified purchaser (a confirmed order with `total_minor > 0`) on every read. No table, no write path. The attendee and purchaser counters come from Events (`events/rewards_sources.py`, installed through `badges.register_counter` from the Events manifest's `registrations`, #2873); a badge with no counter is `available: false`. The public organiser badge is the existing `verified` on Events organisers.
- **Account page (U1):** `GET /rewards/me/tickets` returns the account's Events tickets (owned by Events: `events/account_tickets_router.py`, mounted as `events.account_tickets` between this module's `router` and `programs_router` so the OpenAPI path order is unchanged; rewards imports no Events code, #2873), because the account token cannot call the app-scoped `/events/me/tickets`. Web: `apps/web/auth` Tickets and Rewards tabs.

## Earn sources, gamification and organisation views (PF8, PF9, PF11 API)

- **Earn sources (`sources.py`):** the catalogue of qualifying source types (`events.admission`, `bookings.completed`, `billing.invoice_paid`, `payments.succeeded`, `rewards.venue_check_in`). `ProgramCreate.qualifying_source_type` (default `events.admission`) must be in it (422 otherwise). `service.record_qualifying_action(session, source_type, source_id, organisation_id, user_id)` is the one entry point: it rejects unknown sources, credits every active programme of the organisation with that source through `earn_for_source` (idempotent per programme and source, velocity flag applies) and returns the new entries. Events calls it from `rewards_hook`. Other products call `emit_qualifying_action` in their own transaction; the outbox handler in `outbox_handlers.py` calls this function.
- **Gamification tables (migration `rewardsgame20261020`, `src/rewards_gamification/models.py`):** `venue` (organisation, name, `secret_encrypted` Fernet via `ORG_SECRET_ENCRYPTION_KEYS`; creating or scanning without keys is 503; the secret is never returned or audited), `trail` (organisation or NULL = platform, kind parish/festival/custom, optional window, status draft/active/archived), `trail_stop` (position, label, venue, `required_check_in` needs a venue), `check_in` (`UNIQUE (user_id, venue_id, local_date)`, `local_date` in Grenada time), `achievement_definition` (globally unique `key`, rule `attended_n_events {n}` / `visited_all_stops_of_trail {trail_id}` / `streak_days {days}`) and `achievement_award` (unique per user and definition). Not audited yet.
- **Venue QR (`qr.py`, pure):** token `v1.<venue_id>.<window>.<hmac>`, 60-second windows, HMAC-SHA256 truncated to 32 hex characters, constant-time compare, +-1 window tolerance. The display screen polls `GET /rewards/org/venues/{id}/qr-token` (org admin). Every failure (malformed, unknown or inactive venue, bad MAC, expired) is one 400, so the API is not an oracle.
- **Check-in (`rewards_gamification/service.check_in`, `POST /rewards/me/check-ins`):** a real-world scan only, never an app-open event. One per person, venue and Grenada day (409). It records the visit, calls `record_qualifying_action(rewards.venue_check_in, source_id=check_in.id)`, then evaluates achievements (platform ones plus the venue organisation's). Trail progress, the passport and the streak are derived from `check_in` rows on every read (`GET /rewards/me/passport|streak|achievements`); streaks use gaps-and-islands SQL and a day is not lost until it has passed. `attended_n_events` counts non-reversed `events.admission` earns and is evaluated at check-in (and by whatever calls `evaluate_achievements` later).
- **Organisation zone:** `GET|POST /rewards/org/venues`, `GET|POST /rewards/org/trails`, `PATCH /rewards/org/trails/{id}`, `POST /rewards/org/trails/{id}/stops`, `GET|POST /rewards/org/achievements`, `POST /rewards/org/programs/{id}/pause|resume`, `GET /rewards/org/entries` and `/rewards/org/redemptions` (no account identity). Each read needs its own key (#4346: `rewards.{venues,trails,achievements,leaderboard,challenges,entries,redemptions}.read`; owners and admins hold them, members through the default bundle `rewards-member`), writes each need a `rewards.{venues,trails,achievements,challenges,programs}.manage` key (#4346; held by owners and admins through the role rule, in no default bundle), all need the `rewards` entitlement (the `*Reader` and `*Manager` aliases live in `dependencies.py`). `POST`/`PATCH /rewards/programs` need `rewards.programs.manage`; listing programmes and `/rewards/redemptions/confirm` stay member or API-key routes (`rewards.read` / `rewards.write` scopes, `org_or_key`).
- **Sample content:** `seed.seed_parish_explorer(session, organisation_id)` (idempotent; six parish venues, a trail and a completion achievement). Call it from a script or admin task; it is not run at startup or in a migration.
- **Still banned (ADR-0085 section 3; tests assert what they can):** cash withdrawal, buying Points, stamps or XP with money, transfer of redeemable value, random prizes, rewards for opening the app, spend-ranked boards. The social layer lives in `rewards_social`.

## Social layer

Moved to the `rewards_social` module (#2995): leaderboards, challenges and gifting. See `src/rewards_social/AGENTS.md`. `rewards` does not import it; it imports `rewards` and `rewards_gamification`.

## Gamification

Moved to the `rewards_gamification` module (#2995): venues, trails, check-ins, achievements, QR (`qr.py`), sample seed. See `src/rewards_gamification/AGENTS.md`. `rewards` imports none of it; the venue check-in summary reader is installed from that module's manifest `registrations`. The organisation ledger views (`/rewards/org/entries`, `/rewards/org/redemptions`) stay here.

## Integration with Events (no Events code is edited)

Events admissions credit stamps in the admission's own transaction: `events/rewards_hook.credit_admission` calls `record_qualifying_action` (idempotent per programme and admission) when a ticket is scanned, and `reverse_for_tickets` calls `reverse_for_source("events.admission", ...)` when the event is cancelled or a paid order is fully refunded. There is no sync job (`sync_event_rewards` and `events_link` are gone). E3-E5 should keep `orders.status` / `tickets.status` honest (`confirmed`/`valid` only while the sale stands); admission and reversal key off those.

## Outbox and API keys (wiring)

- **Outbox:** `service.emit_qualifying_action(session, source_type, source_id, organisation_id, user_id)` enqueues topic `rewards.qualifying_action` in the caller's transaction (dedupe key `<source_type>:<source_id>:<user_id>`; no commit; unknown source types raise). `outbox_handlers.py` registers the handler (imported by `worker.main` startup and `drain_outbox`): it skips deleted accounts and calls `record_qualifying_action`, which is idempotent. Bookings emits `bookings.completed` on completion.
- **API keys:** `GET /rewards/programs` (`rewards.read`) and `POST /rewards/redemptions/confirm` (`rewards.write`) also accept an organisation API key (`RewardsOrgRead`/`RewardsOrgStaff`); a key-confirmed redemption has `settled_by_user_id` NULL and a system audit actor.

## Barrels-wide summary (#2729, `summary.py`)

- `GET /rewards/me/summary` (account zone, `OwnAccountAnyUser`) derives a level and points on every read (these points are XP under ADR-0085; the field is renamed in #3416 slice 2). Each source is read from its own record (events admissions through tickets and orders, completed bookings through the contact link, venue check-ins), and the other catalogue sources from `rewards.entry` earns that are not reversed, counted once per source id. A new catalogue source is read from the ledger until it gets a direct reader. Products install their readers with `summary.register_reader(source_type, reader)` from their manifest's `registrations` (Events: `events/rewards_sources.py`; Bookings: `bookings/rewards_source.py`), so rewards imports no product (#2873). None is built in: `rewards.venue_check_in` is installed by `rewards_gamification/rewards_source.py` (its manifest `registrations`). A product whose registration did not run is read from the ledger instead, without an error, so `tests/rewards/test_product_sources.py` pins that Events and Bookings install theirs.
- Points per source are fixed in `sources.py` (`points`), and the app per source is `app`. Payment size never changes points.
- Nothing is stored. A test asserts the statement count does not grow with activity.

## Tests

`tests/rewards_gamification/test_gamification.py` (+ `test_gamification_migration.py`): sources catalogue, idempotent replay, QR validity/expiry/tamper, Grenada-midnight check-in boundary, streaks, trail progress, achievement idempotency, isolation and entitlement, organisation ledger views, seed. `tests/rewards/test_rewards.py`: ledger invariants (append-only trigger, idempotent earn, reversal, uniqueness), pending/confirmed, velocity flag, redemption flow and cross-organisation denial, caps, programme roles, `rewards.manage` permission and audit, adjustments, flag review, badge derivation and degradation, tickets bridge. `tests/rewards/test_product_sources.py`: Events and Bookings install their readers and badge counters; a badge without its product is unavailable. `tests/rewards/conftest.py` reuses the Events disposable database fixture.

## Related

`docs/strategy/barrels-product-strategy.md` (Loyalty and responsible gamification), `src/organisations/AGENTS.md`, `src/events/AGENTS.md`, `src/audit/AGENTS.md`.
