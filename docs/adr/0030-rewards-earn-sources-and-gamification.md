# ADR-0030: Rewards earn sources and gamification

## Status

Built (API). Accepted by the owner 2026-10-20: gamification, rewards and points are central to Barrels. The owner approved the scope on 2026-10-20 (foundations slices PF8–PF11). API implemented for PF8 (earn-source catalogue and `record_qualifying_action`, outbox handler in `src/rewards/outbox_handlers.py`), PF9 (venues, signed QR, check-ins, trails, achievements, streaks), PF10 (opt-in leaderboards, community challenges and stamp gifting, each behind a feature flag, gifting also behind a hard setting refused in production) and the API half of PF11 on branch of 2026-10-20. This amends the rewards guardrails in the [foundations plan](../exec-plans/barrels-foundations-plan.md#barrels-id-and-rewards) and `src/rewards/AGENTS.md`. Amended 10 Dec 2026 by [ADR-0085](0085-barrels-game-layer.md) (the Barrels game layer; the derived total becomes XP).

## Context

Rewards U1–U4 are built:
- an append-only ledger with pending and confirmed entries;
- organisation-funded stamp cards;
- one-time redemption codes;
- derived trust badges;
- the account Rewards tab.

Stamps come from one source only: Events admissions, through the dedicated job `sync_event_rewards`. The owner wants rewards to work across every Barrels product. They also want more gamification, including some mechanics the original guardrails banned.

## Evidence

**Facts:**
- `program.qualifying_source_type` takes a single value, and earning is wired only for `events.admission` (`src/rewards/events_link.py`). (high)
- Passport and trails (U5) are planned but not built. (high)
- The original guardrails banned leaderboards, random prizes, rewards for opening the app, transfers, cash-out and buying points (`docs/strategy/barrels-product-strategy.md`, Loyalty and responsible gamification, before this record). (high)

**Interpretation:**
- Leaderboards and streaks lift engagement in reference products. They also create privacy exposure and engagement-farming incentives. (heuristic, medium)
- Transferable stamps look like stored value, which may need a licence in Grenada. (speculation; needs legal advice; medium)

**Uncertainty:**
- The regulatory position of transferable, non-cash stamps. This must be settled before gifting is enabled in production. (low)

## Options considered

1. **Keep the original guardrails.** Lowest risk, but less engagement, and it overrides the owner's product call.
2. **Relax them with constraints (chosen).**
3. **Relax them fully,** including spend-ranked leaderboards and purchasable or cash-out points. Rejected: this adds stored-value and consumer-protection exposure.

## Decision

**PF8: generic earn sources**
- Any domain emits `rewards.qualifying_action` to the PF2 outbox, carrying a source type, a source reference, the organisation and the person.
- Rewards credits idempotently by source reference.
- `qualifying_source_type` becomes a catalogue. The first entries are Events admission, booking completed, invoice paid and payment succeeded.
- The Events admission path moves off `sync_event_rewards`.

**PF9: gamification core**
- Passport and trails (U5), including the sample "Parish Explorer".
- Achievements derived from records.
- Streaks driven by **real-world check-ins**: a signed, rotating venue QR, counted once per venue per day. Opening the app never counts.

**PF10: social layer** (each piece behind a feature flag, PF7)
- **Leaderboards:** opt-in and off by default. Ranked by actions, never by spend. Scoped to friends, an organisation or a community. A hidden-name option is available.
- **Community challenges:** time-boxed, with a shared non-monetary reward.
- **Stamp gifting:** limited to non-redeemable Passport stamps, or capped, and never cash-equivalent. **It stays off in production until an accountant and legal sign-off.**

**PF11: organisation rewards admin**
- Organisations manage stamp cards, trails and challenges and confirm redemptions, through organisation-zone routes and UI.

**Consumer protection (owner decision 2026-10-20):** points expire after 12 months with no activity, with a reminder 30 days before. Gifting stays off.

**Events:** Events still use `sync_event_rewards` (`src/worker/main.py`); it goes away when Events moves into the main database (ADR-0003 rewrite). (Note, 21 Nov 2026 (fact check; the decision is not changed): done: Events is a schema in the main database, `sync_event_rewards` is gone, and admissions credit stamps in their own transaction through `events/rewards_hook.py`; see `docs/api/rewards-reference.md`.)

**Still banned:** cash withdrawal, buying points or stamps, random prizes and loot mechanics, rewards for opening the app, and spend-ranked public boards.

## Consequences

- Any Barrels product can reward real actions without writing its own sync job.
- Privacy notices need updating for leaderboards.
- Gifting carries a compliance dependency that blocks its production launch.

## Amendment (#2729, 5 Dec 2026): derived platform level

A derived, non-redeemable Barrels-wide level and points now exist. `GET /rewards/me/summary` counts the signed-in person's real, non-reversed actions in every Barrels app and maps the total to a fixed level table. Nothing is stored and no ledger row is written, so the points are not stamps, cannot be redeemed, transferred or bought, and do not change any programme balance. The points per action (10 for an admission or completed booking, 5 for a payment, invoice or check-in) are fixed in the earn-source catalogue (`sources.py`). The guardrails above still hold: no rewards for opening the app, no payment-size weighting, no spend-ranked boards.

**Open owner question (#2758): expiry of the derived total.** The owner's decision of 20 October 2026 is that a stored points balance expires after 12 months with no activity, with a reminder 30 days before. The derived summary stores nothing, and the current build shows all non-reversed activity with no window. Whether the derived level and total follow the same 12-month rule is not decided. Until the owner decides, no window is applied, and the strategy text ("No hidden expiry", `docs/strategy/barrels-product-strategy.md`) and this total may disagree.

## Amendment (#3416, 10 Dec 2026): Barrels game layer

[ADR-0085](0085-barrels-game-layer.md) renames the derived total above to XP and decides that it never expires, which answers the open question. It adds a spendable Points balance in stages, a weekly streak with freezes, capped referrals and kid-safe defaults for people under 13 (every feature stays open to all ages). The bans above still hold; the one new allowance is a streak freeze bought with Points, never with money. Nothing in ADR-0085 is built. Its stages are gated: a business's points wait for an accountant's sign-off of the liability report, Barrels Points wait for a lawyer, an accountant and the earning and abuse rules, and spending across businesses is forbidden until the owner holds written legal advice.
