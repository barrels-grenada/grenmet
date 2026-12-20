# rewards domain — agent context

**Owner:** Barrels platform (Barrels ID rewards, U1-U4; plan: `docs/exec-plans/barrels-foundations-plan.md`). Not a GAA/GMS module.

This file holds the rules in short form. How each part works (ledger, redemption, earn sources, badges, summary, wiring) is in
[`docs/api/rewards-reference.md`](../../../../../docs/api/rewards-reference.md): read the section for the
area you change before editing it, and update it in the same PR.

**Guardrails (ADR-0030, amended by ADR-0085, the Barrels game layer; do not weaken further without an owner decision):** XP is derived status, never stored, spent, bought or expired; it drops only when the action that earned it is refunded or cancelled. Approved and built (PF10, behind flags): opt-in action-ranked leaderboards, community challenges, check-in streaks and capped or non-redeemable stamp gifting (gifting stays off in production until an accountant and legal sign-off). **Decided in ADR-0085 and not built; nothing here is permission to switch anything on:** Points as `rewards.entry` rows only, spent in stages. Stage 1, a business's points at that business, waits for an accountant's sign-off of the liability report. Stage 2, Barrels Points on perks Barrels funds, waits for a lawyer and an accountant and for the earning and abuse rules (fixed amounts per action, never per currency unit; none from any action at a business where the person is an owner, member or staff; referral rewards reverse on a refund; one verified phone number per rewarded account; velocity flag and caps). Stage 3, spending across businesses, is forbidden until the owner holds written legal advice. A streak freeze may be bought with Barrels Points, never with money (at most 2 held, earned and bought together; off until stage 2). Every feature is open to all ages; people under 13, and accounts with no date of birth (#3425), get kid-safe defaults (a generated alias on leaderboards, no sending invites, no marketing or nudges, no individual analytics events, a parent can see Points activity or turn Points off). Still banned: cash withdrawal, person-to-person transfer of redeemable value, purchase of stamps, Points or XP with money, or anything that acts as stored value; random prizes, rewards for opening the app and spend-ranked boards. Stamps and Points come only from a real action in the earn-source catalogue, a customer's own redemption, or an audited adjustment.

## Invariants

- **Entitlement:** organisation routes (`/rewards/programs`, `/rewards/redemptions/confirm`, the `/rewards/org/*` zone) require the `rewards` entitlement (`require_org_app`, PF1). Each org read has its own key (`rewards.{venues,trails,achievements,leaderboard,challenges,entries,redemptions}.read`, #4346); writes each need a `rewards.*.manage` key (#4346; list in the reference). `/rewards/org/entries` and `/redemptions` show no account identity.
- **The ledger (`rewards.entry`) is append-only.** A trigger rejects DELETE and any UPDATE beyond `status`, `settled_at`, `settled_by_user_id`, and never reopens a `reversed` entry. Balances are SQL SUMs, never stored. Every status write goes through `move_entry` (`transitions.py`); service functions flush, the caller commits.
- **Uniqueness:** `transaction_ref` is unique and a partial unique index covers earns per `(program, source_type, source_id)`, so a repeated check-in or replayed sync credits nothing. A reversed source is never credited again. Reversal (`reverse_for_source`) is idempotent.
- **Earning:** only `record_qualifying_action` for a source in the `sources.py` catalogue (unknown sources are rejected; points are fixed per source, payment size never changes them). Other products use `emit_qualifying_action` in their own transaction (outbox topic `rewards.qualifying_action`); the handler skips deleted accounts.
- **Redemption:** a one-time 8-character code; staff of the funding organisation confirm (other organisations' codes are 404); one open redemption per card; work per account and programme is serialised with `pg_advisory_xact_lock`. Confirming needs `rewards.write` (organisation API key or staff); `rewards.read` only allows `GET /rewards/programs`. A key-confirmed redemption has `settled_by_user_id` NULL and a system audit actor.
- **Account deletion is anonymisation (#1375, ADR-0058):** open codes are cancelled, ledger rows stay under the anonymous account id, never deleted.
- **Velocity flag:** more than `REWARDS_VELOCITY_MAX_EARNS` earns in the window opens one `review_flag` per account; entries are kept.
- **Adjustments:** `POST /rewards/admin/adjustments` needs `rewards.manage` (reason required, never below zero). Every ledger, programme and flag write is audited (`audit.py`; `rewards_account` readable with `rewards.manage`, `rewards_program` also by that organisation's admins).
- **Venue QR and check-ins** (module `rewards_gamification`): signed, 60-second windows, constant-time compare, every failure the same 400 (no oracle). Venue secrets are Fernet-encrypted, never returned or audited. A check-in is a real-world scan only, one per person, venue and Grenada day.
- **Badges and summary are derived on every read:** no table, no write path, no stored points; a test asserts the statement count does not grow with activity. Products install readers and counters from their manifests' `registrations`; rewards imports no product (#2873).
- **Module boundaries:** `rewards` imports neither `rewards_social` nor `rewards_gamification`; the social layer and gamification live there (#2995). Events credit stamps in the admission's own transaction (`events/rewards_hook.py`); keep `orders.status` and `tickets.status` honest.
- **Still banned (ADR-0085 section 3):** cash withdrawal, buying Points, stamps or XP with money, transfer of redeemable value, random prizes, rewards for opening the app, spend-ranked boards.

## Read before you change

| Area | Reference section |
| --- | --- |
| Tables, ledger, uniqueness, reversal, redemption, adjustments, velocity, audit | Ledger, redemption and permissions |
| Badges, `GET /rewards/me/tickets` | Badges and account page |
| `sources.py`, gamification tables, QR, check-in, org zone, seed | Earn sources, gamification and organisation views |
| Leaderboards, challenges, gifting | Social layer |
| Venues, trails, achievements | Gamification |
| Events hook | Integration with Events (no Events code is edited) |
| Outbox handler, API keys | Outbox and API keys (wiring) |
| `summary.py`, level and points | Barrels-wide summary (#2729, `summary.py`) |

## Tests
`tests/rewards/` (`test_rewards.py`, `test_product_sources.py`), `tests/rewards_gamification/`; scope in the reference.

## Related
`docs/strategy/barrels-product-strategy.md` (Loyalty and responsible gamification), `src/organisations/AGENTS.md`, `src/events/AGENTS.md`, `src/audit/AGENTS.md`.
