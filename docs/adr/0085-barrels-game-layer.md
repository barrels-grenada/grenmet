# ADR-0085: Barrels game layer

## Status

Accepted 10 Dec 2026 (#3416, the owner's eight decisions). Not built. Amends
[ADR-0030](0030-rewards-earn-sources-and-gamification.md) (the guardrails, the
derived level of 5 Dec 2026 and its open expiry question) and
[ADR-0058](0058-shared-profile-fundamentals-and-loyalty.md) (decision 4, scope
of points, and decision 5, gamification). Everything in those two records that
is not named here still holds. Uses
[ADR-0075](0075-analytics-event-vocabulary-and-daily-counts.md) and
[ADR-0077](0077-module-boundaries.md) and changes neither. The owner answered
follow-up questions the same day, and replaced the 13-and-over rule in
decision 8 with "design for everyone at all ages"; the answers are written
into the decision below and listed under "Owner answers". Some details here
go beyond what #3416 and those answers say. Those that allow something are
marked "proposed, awaiting owner confirmation" and listed at the end. The
rest only tighten: the earning and abuse rules for Barrels Points, the
generated alias, the limits on the parent link, the bindings of the
permission keys and the analytics rule came from the security reviews of this
record. The
open points do not block slices 2 to 5.

## Context

The owner wants Barrels to feel like a living game. People earn as they use
Barrels: purchases, bookings, tickets, check-ins and invites. Businesses set
their own rewards. Streaks, levels and achievements bring people back.

Two earlier records already cover most of the ground. ADR-0030 opened the
rewards ledger to every product and added the passport, achievements,
check-in streaks and an opt-in social layer, and it kept a list of bans.
ADR-0058 made points a per-business programme on the same add-only ledger. On
5 Dec 2026 an amendment to ADR-0030 added a Barrels-wide level and a number
called "points" that is derived on every read and cannot be spent.

That leaves one word, "points", meaning two different things, and no decision
on a balance that people can spend outside a single business's stamp card.
This record separates the two, and says what a spendable balance may and may
not do.

## Evidence

- **Facts (high):**
  - `rewards.entry` is append-only, keyed by account and organisation, and
    balances are always sums. Its kinds today are `earn`, `redeem`, `reverse`
    and `adjust`; the only programme kind is `stamp_card`
    (`src/rewards/models.py`, `src/rewards/AGENTS.md`).
  - `GET /rewards/me/summary` derives a level and "points" from real,
    non-reversed actions. Nothing is stored and no ledger row is written
    (`src/rewards/summary.py`).
  - Streaks today count days with a venue check-in, derived from `check_in`
    rows; the achievement rule is `streak_days`
    (`src/rewards_gamification`).
  - Leaderboards, challenges and gifting are behind feature flags, and
    gifting is refused in production (`src/rewards_social/AGENTS.md`).
  - Points expiry (12 months with no activity, a reminder 30 days before) was
    decided in ADR-0030 and is not built. ADR-0058 planned the entry kinds
    `expire`, `forfeit` and `debt` and the programme kind `points`; none is
    built.
  - The account holds no date of birth for customers. The profile planned in
    ADR-0058 keeps a birthday as day and month only; the owner's decision in
    #3425 (10 Dec 2026) adds an optional full date of birth to the profile.
  - Phone verification is not built (#2571).
- **Interpretation:**
  - A status score and a spendable balance behave differently and need
    different rules. Mixing them is what makes loyalty schemes confusing and
    what makes a status score start to look like money. (best practice, high)
  - A balance that can be spent only with the party that issued and funded it
    is an ordinary loyalty scheme. A balance that can be spent at any business
    begins to look like stored value, and one business ends up owing for
    another's promise. (speculation; needs legal advice; medium)
  - Weekly streaks suit how often people really use these services. A daily
    streak rewards opening the app, which is banned. (heuristic, medium)
- **Uncertainty:**
  - Whether Points that can be spent across businesses need a licence or other
    permission in Grenada. Written legal advice settles it; until then that
    stage is not built. (low)
  - What the law requires when a person under 13, or any minor, holds and
    spends Points or appears on a leaderboard. This is a question for the
    lawyer; the kid-safe defaults in section 5 are the starting position, not
    the legal answer. (low)
  - How an accountant wants the amounts owed for Barrels Points and for each
    business's points reported. (low)

## Options considered

| Option | Gain | Cost or risk | Chosen |
| --- | --- | --- | --- |
| A. Keep one derived number; nothing spendable beyond stamp cards | Nothing to build, no new exposure | No reason to come back, businesses cannot shape their own rewards, and "points" keeps two meanings | No |
| B. One currency that is both status and spendable | Simple to explain | Spending lowers a person's level; expiry and refunds would take status away; a status score becomes something owed | No |
| C. Two currencies, spending opened in stages, each party funds its own (this record) | Status is safe and permanent; value owed stays small, named and reported; each stage has its own gate | Two words to teach; more ledger kinds; an optional date of birth and kid-safe defaults | Yes |
| D. Open spending at any business now, with a shared pool | Most attractive to people | Looks like stored value before any legal advice; settlement disputes between businesses | No |

## Decision

### 1. The decisions

| # | Topic | Decision |
| --- | --- | --- |
| 1 | Currencies | Two. **XP** is for status: levels, streaks and badges. XP never decays and is never spent; it drops only when the action that earned it is refunded or cancelled. **Points** are a balance a person can spend |
| 2 | What Points buy | Staged. A business's points are spent at that business. Barrels Points are spent only on perks Barrels funds: subscription discounts, fee waivers, merchandise and event perks. Spending at any business waits for written legal advice. Never cash |
| 3 | Funding | Each funds its own. There is no shared pool and no settlement between businesses |
| 4 | Streak | The headline streak is weekly: at least one real action in a Grenada week, Monday to Sunday in Grenada time. Daily streaks run only during festivals and trails |
| 5 | Streak protection | A freeze is earned: one for every 4 active weeks. A freeze can also be bought with Barrels Points, never with money; buying switches on when Barrels Points launch. At most 2 freezes are held, earned and bought together. A lapse never removes anything already earned |
| 6 | Referrals | Rewarded when the friend takes a first real action, not when the friend signs up. Both people get XP and an achievement, and Points once Barrels Points exist. Phone-verified, at most 10 rewarded invites a month, and an existing account does not count |
| 7 | Expiry | XP never expires. Points expire after 12 months with no activity, with a reminder 30 days before |
| 8 | Age | Designed for everyone, at all ages. Every feature is open to all ages: XP, the passport, badges, stamp cards, spendable Points, referral rewards and leaderboards. People under 13, and accounts with no date of birth, get kid-safe defaults (section 5). Age comes from an optional date of birth in the profile, which is not asked at sign-up (#3425). (Replaces the 13-and-over rule first recorded in #3416) |

### 2. XP and Points

| | XP | Points |
| --- | --- | --- |
| Purpose | Status: level, streak, badges, achievements | A balance to spend on rewards |
| Where it lives | Nowhere. It is worked out on every read from real, non-reversed actions, as `rewards/summary.py` does today | Rows in `rewards.entry`, one programme per funder |
| Spent | Never | Yes, within the stages in section 6 |
| Goes down | Never by decay, expiry, lapse or spending. Only when the action that earned it is refunded or cancelled | By spending, expiry, forfeit, or reversal of the action that earned them |
| Expires | Never | After 12 months with no activity, reminder 30 days before |
| Who owes it | Nobody; it has no value | The funder of the programme: the business, or Barrels |
| Age | Everyone | Everyone; kid-safe defaults for people under 13 and accounts with no date of birth |

**XP.** The derived Barrels-wide number added to ADR-0030 on 5 Dec 2026 is XP
from now on. The name "points" on the summary and in the account app changes
to XP in slice 2; the amounts per action and the level table stay. XP stays
derived: no table, no ledger row and no write path. A person's XP can never be
spent, transferred, bought or converted into Points, and Points never convert
into XP. Payment size still never changes XP. No time window is applied, which
answers the open expiry question in the ADR-0030 amendment: XP does not
expire.

XP counts only actions that still stand. A refund or a cancellation removes
the XP that action earned, as the summary does today, so XP cannot be
collected from purchases that are then refunded. Nothing else lowers it.

**Points.** Points are ledger entries in `rewards.entry` and nowhere else.
There is no second ledger and no stored balance. A points programme is the
`points` programme kind that ADR-0058 planned, with its earning rules and
rewards list stored as data. The entry kinds ADR-0058 planned are now needed
and are added when their slice is built:

- `expire`: written by the daily job when a balance has had no activity for 12
  months;
- `forfeit`: written when an account is deleted or a business leaves;
- `debt`: written when points that were already spent are reversed by a
  refund, and repaid by later earnings.

Spending keeps the existing `redeem` debit and one-time code flow. A streak
freeze bought with Points is a `redeem` entry against a reward on the rewards
list; it needs no new kind. The append-only trigger, the unique
`transaction_ref`, idempotent earning and the audit record apply to every new
kind as they do today. Stamp cards are unchanged: they stay a business's own
programme with their own balance, and they are open to people of every age.

**Barrels Points** are the points of one programme that Barrels itself funds.
They are not a pool of the businesses' points and they are never exchanged for
a business's points. This amends ADR-0058 decision 4, which allowed only a
later platform tier that counted activity: that tier is XP, and Barrels Points
are a separate, Barrels-funded programme beside it.

**How Barrels Points are earned, and the abuse limits.** ADR-0058's earning
rules and limits were written for a business funding its own programme, where
the business carries the cost of its own generosity. Barrels Points are paid
for by Barrels, so they get tighter rules:

- **Fixed amounts per action, never per currency unit.** A Barrels Points
  earning rule gives a fixed amount for a kind of action. The size of a
  payment never changes it. Points per currency unit stays available only to
  a business's own programme.
- **No Barrels Points from a person's own business.** Any action at a
  business where the person is an owner, member or staff earns no Barrels
  Points. That covers payments, bookings, tickets, sales, invoices and venue
  check-ins. This closes paying one's own business, or scanning one's own
  venue code, to collect Barrels-funded fee waivers.
- **Pending until the refund window closes,** as ADR-0058 set for points, and
  reversed with the action. Points already spent become a `debt`.
- **Limits.** The existing velocity flag applies, with a daily cap per person
  and a monthly cap per person on Barrels Points earned. The amounts are set
  in slice 8.
- **Referral rewards reverse.** If the friend's first real action is refunded
  or cancelled, both people's referral Points are reversed and the XP it gave
  stops counting, like any other reversed action.
- **One verified phone number per rewarded account.** A phone number can
  qualify one account, once, for a referral reward. A number already verified
  on another account does not count.

### 3. What is still banned, and what changes

Still banned, for XP, Points and stamps alike:

- buying Points, stamps or XP with money, in any form, including bundles,
  top-ups and paid boosts;
- cash-out, or anything that turns a balance back into money;
- person-to-person transfer of anything that can be redeemed;
- random or mystery rewards and loot mechanics;
- rewards, XP or streak credit for opening the app;
- boards ranked by spending, and any XP or rank that grows with the size of a
  payment;
- anything that acts as stored value: a balance that works like money a
  person has put aside, whatever it is called.

What changes from ADR-0030 and ADR-0058:

| Before | Now |
| --- | --- |
| "Points" meant both the derived level total and a business's programme balance | The derived total is XP. Points always means a ledger balance |
| The only spendable balance was a business's own programme | Barrels may fund its own programme, Barrels Points, spent only on perks Barrels funds |
| Streaks counted days with a venue check-in | The headline streak counts weeks with any real action. Daily streaks stay for festivals and trails only |
| A missed day ended a streak | A freeze covers a missed week. Freezes are earned, and can be bought with Points |
| No referral reward | A capped referral reward, paid on the friend's first real action |
| No age rule | Every feature is open to all ages, with kid-safe defaults for people under 13 and accounts with no date of birth |
| Expiry of the derived total was undecided | XP never expires; Points follow the 12-month rule |

Gifting does not change: it stays limited to passport stamps and off in
production (ADR-0030). A referral reward is not a transfer between people:
Barrels issues each person's reward from its own programme, and neither person
gives up anything.

### 4. The streak freeze, and why buying one with Points keeps the ban

A freeze keeps the weekly streak alive through one week with no real action.
One is earned for every 4 active weeks. A person can also buy one with
Barrels Points, because a freeze is a perk Barrels funds. At most 2 are held
at any time, earned and bought together, so Points cannot stockpile
protection. A freeze can never be bought with money.

Buying is switched on when Barrels Points launch (slice 8). Slice 3 ships
earned freezes only. The price is set in slice 8.

This is the one place where something in the game is "bought", so the reason
it is allowed is written down:

1. **No money enters.** The ban on buying points exists so that money cannot
   be turned into a balance, which is what makes a balance act as stored
   value, and so that nobody can pay to get ahead. A freeze purchase moves
   Points out of a balance. Nothing is paid in.
2. **The path from money stays closed.** Points come only from real actions
   and cannot be bought. So there is no route from money to Points to a
   freeze. If Points could ever be bought, this exception would become
   pay-to-keep-your-streak; that is why the two rules stand or fall together.
3. **It is ordinary redemption.** Spending Points on a reward is what Points
   are for. A freeze is one more entry on the rewards list, funded by Barrels
   like its other perks.
4. **A freeze is not value.** It cannot be transferred, gifted, sold, cashed
   or turned back into Points. It has a fixed, published price and a cap on
   how many are held, and there is nothing random about it.
5. **It protects status and grants none.** A freeze adds no XP and no Points.
   It only stops a streak from ending, and a lapse removes nothing already
   earned in any case.

A freeze purchase is a real `redeem` entry, so it is audited. It also counts
as activity on the balance, which restarts the 12-month expiry clock.
(Proposed, awaiting owner confirmation.)

The exception depends on Barrels Points being hard to farm. The earning and
abuse rules in section 2 are part of it, and the purchase is not switched on
without them.

### 5. Everyone, at all ages

The game is designed for everyone. No feature has a minimum age: XP, levels,
the passport, badges, achievements, streaks and freezes, stamp cards,
spendable Points, referral rewards and leaderboards are all open to all ages.

People under 13 get kid-safe defaults. So does every account with no date of
birth, until the person adds one: unknown counts as under 13.

| Area | Default for a person under 13, or with no date of birth |
| --- | --- |
| Leaderboards | Always shown by an alias that Barrels generates, never a name. They cannot type their own alias, and the `show_name` choice is not offered and is ignored if sent |
| Referrals | They cannot send invites. That they can still be invited, and that the person who invited them is then rewarded, is proposed, awaiting owner confirmation |
| Notifications | No marketing and no nudge notifications. Messages about their own activity, such as a redemption code or the expiry reminder, still arrive |
| Points | A parent can see their Points activity, and can turn Points off for them |
| Analytics | A person whose date of birth says under 13 sends no individual analytics events (a missing date does not count as under 13 here, amended 2 January 2027) |

- **The alias is generated.** A typed alias is free text, so a child could
  type a name or a school. For a person under 13 the leaderboard shows only a
  system-generated alias (for example two words and a number) or "Anonymous
  explorer". The API refuses a typed `display_alias` for them and ignores one
  stored earlier. The same holds for an account with no date of birth.
- **Age comes from an optional date of birth** (owner decision, 10 Dec 2026,
  #3425). The profile gains an optional date of birth, edited in the account
  profile and not asked at sign-up, so registration stays simple. Nothing
  asks "are you under 13?". Only the person, and Barrels staff holding a
  dedicated key, can see it. It is never public and never sent to Sentry or
  analytics. #3425 builds the field and one helper that answers "is this
  account under 13 today, in Grenada time"; the game reads only that answer.
  #3425 also builds, with tests, every rule under "Who can change it" below:
  the marker that a date was once set, the refusals, the linked-account rule,
  the per-parent switch, what ends a link and "Points off", and the staff
  overrides.
- **No date of birth means the defaults.** An account that has not added a
  date of birth is treated as under 13. That covers every existing account
  until its owner adds one. Nothing is blocked: the person still earns,
  spends and joins leaderboards, under the defaults.
- **The defaults end on the 13th birthday,** by themselves, because age is
  worked out from the date of birth on each read. Nothing is stored about
  age beyond the date.
- **Who can change it.** The date of birth is self-declared, and an earlier
  date lifts every default. (A parent link and "Points off" end only under
  the rule further down.) The rules below are
  chosen to close a self-unlock path, following the owner's kid-safe
  principle:
  - A person can add a date of birth once, when the account has never had
    one.
  - **Linked accounts.** While a parent link or "Points off" exists on the
    account, a first add that would make the account 13 or over is refused
    for the person alone. It needs the approval of every parent who holds a
    link or a switch on the account, or of Barrels staff (key 2, section 8).
    That set is read when the date is applied, not when it is requested.
  - Once a date has been set, the person can only move it later, which makes
    them younger. That holds even when the earlier date would still leave
    them under 13, so nobody can bring a 13th birthday forward.
  - A person can remove the date. The account then returns to the defaults.
    The account remembers that a date was once set, without keeping the date.
  - Setting an earlier date, or adding a date again after a removal, is
    refused for the person. Only Barrels staff holding the dedicated global
    permission key can do it (key 3, section 8).
  - Every change is audited, without the date itself in the audit payload.
- **Gate: no parent-link feature ships before parent verification is
  decided.** Chosen to close a self-unlock path. Everything below assumes a
  verified parent. Today a link would need only the child's confirmation, so
  a child could link a second account of their own as "parent". Until open
  point 2 says how a parent is verified, no link, no parent's view, no
  "Points off" and no parent approval of a date is built or switched on in
  any environment.
- **The parent link.** A parent is linked only when the request is confirmed
  from the child's own signed-in account, and the link, every view through
  it, by a parent or by staff, and its removal are audited. A link shows
  where a child goes, so a link nobody confirmed from the child's side is
  never created. The child's account shows who is linked. A linked parent has
  the two powers the owner gave: see the child's Points activity, and turn
  Points off. Beside those, a linked parent can approve the child's own date
  of birth, as above and below; that is a consent, not a power to set, change
  or see a date. A parent gets no further power; any is a new owner decision.
- **Each parent has their own "Points off" switch, and it outlives the
  link.** Chosen to close a self-unlock path. Points stay off while any
  parent's switch is on. A parent can lift only their own switch, never
  another parent's, so a second linked account cannot undo the first.
  Removing a link does not lift that parent's switch: only that parent, or
  staff with key 6, can.
- **What ends a parent's link or switch.** Chosen to close a self-unlock
  path. Each parent's link and switch are judged separately. They end only
  when:
  1. that parent removes their own link or lifts their own switch; or
  2. Barrels staff remove them, the link with key 5 and the switch with
     key 6 (section 8), audited; or
  3. the 13th birthday arrives on a date of birth that that parent approved,
     or that staff approved.

  Another parent's approval never ends this parent's link or switch, so an
  account linked earlier or later cannot approve a date on the real parent's
  behalf. A date the child entered alone never ends any link or switch,
  whenever it was added, and even when the birthday later passes. The child
  cannot remove a link alone.
- **The API applies the defaults, not the page.** The leaderboard reader
  returns the generated alias, the invite route refuses, and the nudge sender
  skips the person, whatever a client sends.
- **Points turned off** by a parent stops new Points from being credited and
  spent for that person. It removes nothing: the balance already earned stays
  and follows the ordinary expiry rule. XP, badges and stamp cards carry on.
  (Proposed, awaiting owner confirmation.)
- **No individual analytics events.** ADR-0075 sends no behavioural events
  for anything aimed at children under 13. This record goes further for the game: an account whose date of birth says under 13 sends no individual events at all, with or without consent (#3425). **Amended 2 January 2027 (owner):** for analytics only, an account with no date of birth is no longer treated as under 13, because the owner does not expect people under 13 to use the sites. Every other default in this section still treats a missing date as under 13. Its actions may still be counted in the
  daily totals, which hold no personal data.
- **The legal question about minors stays with the lawyer.** These defaults
  are the product position. They are not advice that minors may hold Points,
  and the lawyer's review before stage 2 covers it.

### 6. Spending, in stages

| Stage | Who funds | Where Points are spent | Gate before it is switched on |
| --- | --- | --- | --- |
| 1 | The business | At that business only, on its own rewards list | An accountant signs off the wording of the liability report (ADR-0058) |
| 2 | Barrels | Only on perks Barrels funds: subscription discounts, fee waivers, merchandise, event perks, streak freezes | A lawyer and an accountant review the programme and its terms; the earning and abuse rules in section 2 are built and tested |
| 3 | A partner business, for its own offer | At businesses other than the one where the Points were earned | **Written legal advice, held by the owner, that says this is permitted and on what terms.** Not built, not designed in detail and not switched on in any environment before then |

Rules for every stage:

- Never cash, and never a cash equivalent such as a voucher that can be
  refunded for money.
- Each funder pays for its own rewards. There is no shared pool and no
  settlement between businesses. Stage 3, if it is ever allowed, is designed
  only after the advice and gets its own record.
- A discount or fee waiver bought with Barrels Points reduces what Barrels
  charges. It never changes what a business is paid.
- Each stage is behind its own feature flag
  ([ADR-0020](0020-feature-flags-with-success-metrics.md)) and stage 3 also
  behind a hard setting refused in production, as gifting is today.
- The liability report covers every programme, Barrels' own included.

### 7. Streaks and referrals

- **Weekly streak.** A week runs Monday to Sunday in Grenada time, and counts
  when the person has at least one real action in it. A real action is one from the earn-source
  catalogue (`sources.py`): an admission, a completed booking, a payment, a
  venue check-in and the sources added later. Opening the app, signing in and
  viewing a page never count. The streak is derived on every read, like XP.
- **Daily streaks** exist only inside a festival or a trail with a window, and
  end with it. The existing check-in streak and the `streak_days` rule serve
  these.
- **A lapse** ends the streak count and nothing else. XP, level, badges,
  achievements and Points are untouched.
- **Referrals.** The reward is issued when the invited person takes a first
  real action, never at sign-up. The invited person's phone must be verified
  (#2571) and the account must be new. At most 10 invites are rewarded per
  person per month; more can be sent, and they earn nothing. Both people get
  XP and an achievement. Points are added once Barrels Points exist. A phone
  number qualifies one account once, and the reward reverses if the first
  action is refunded or cancelled (section 2). A person under 13 cannot send
  invites; that they can be invited is proposed (section 5).
- **Nudges.** Game notifications are capped at one nudge a week per person
  (slice 9), and a person can turn them off. A person under 13 gets none.

### 8. Where the code goes

`rewards` keeps the ledger, programmes, earning rules, the rewards list,
expiry and the summary. `rewards_gamification` keeps streaks, freezes,
achievements, trails and check-ins. `rewards_social` keeps leaderboards,
challenges and gifting. The date of birth and the under-13 helper belong to
the profile work in #3425. Referrals and the parent's view are placed when
their slices are designed. Products still only emit `rewards.qualifying_action`
through the outbox; `rewards` imports no product (ADR-0077). Every schema
change is additive.

**Who may do what is set by small permission keys** (owner rule, 10 Dec 2026,
#3424). Each role-gated action in this record gets a permission key of its
own, declared by the module that owns the action and registered in
`src/auth/permissions.py`. No action here is tied to a role name or to
"staff" in code. The binding and the risk level of each key are fixed here,
because #3424 lets an organisation grant its own keys and these must not all
be grantable by a business.

One key per action, chosen to close a self-unlock path: each key names one
action, so granting one never grants another. The ten staff actions are ten
keys, and the four business actions are four keys.

| # | Action, one key each | Binding | Risk | Also |
| --- | --- | --- | --- | --- |
| 1 | Seeing a person's date of birth | Global, never organisation-bound | Above standard: two-step sign-in and step-up | Barrels staff only; every view audited |
| 2 | Approving a linked account's date of birth | Global, never organisation-bound | Above standard: two-step sign-in and step-up | Barrels staff only; audited, without the date |
| 3 | Setting a date of birth on a person's behalf (the only way to an earlier date, or to a date after a removal) | Global, never organisation-bound | Above standard: two-step sign-in and step-up | Barrels staff only; audited, without the date |
| 4 | Viewing a parent link as Barrels staff | Global, never organisation-bound | Above standard: two-step sign-in and step-up | Every view audited |
| 5 | Removing a parent link as Barrels staff | Global, never organisation-bound | Above standard: two-step sign-in and step-up | Audited, reason required |
| 6 | Lifting a parent's "Points off" switch as Barrels staff | Global, never organisation-bound | Above standard: two-step sign-in and step-up | Audited, reason required |
| 7 | Changing the Barrels Points earning rules | Global, never organisation-bound | Above standard: two-step sign-in and step-up | Audited |
| 8 | Changing the Barrels Points catalogue of perks | Global, never organisation-bound | Above standard: two-step sign-in and step-up | Audited |
| 9 | Reviewing abuse flags | Global, never organisation-bound | Above standard: two-step sign-in and step-up | Audited |
| 10 | Making a ledger adjustment | Global, never organisation-bound | Above standard: two-step sign-in and step-up | Audited, reason required |
| 11 | Confirming a redemption at a business | Organisation-bound | Standard | Needs the `rewards` entitlement |
| 12 | Changing a business's earning rules | Organisation-bound | Standard | Needs the `rewards` entitlement |
| 13 | Changing a business's rewards list | Organisation-bound | Standard | Needs the `rewards` entitlement |
| 14 | Reading a business's liability report | Organisation-bound | Standard | Needs the `rewards` entitlement |

A business can never grant, hold or be given any of the ten global keys.

Flag review and adjustments both sit under `rewards.manage` today, at
standard risk. They are split into keys 9 and 10, and adjustments move off
`rewards.manage` and gain the higher risk level, **before any points
programme goes live**, a business's or Barrels' own. An adjustment can create
Points, so it is the most sensitive write in the ledger.

Step-up per key and audited reads are not built yet (ADR-0080). Each route
that uses keys 1 to 10 is checked for both when its slice is built; the table
states the requirement, not what exists. The key names are chosen then.
Other existing keys keep working until their slice splits them.

### 9. Slice order

| # | Slice | Needs first |
| --- | --- | --- |
| 1 | This record | Done |
| 2 | Rewards page (#2730) with the XP name; the summary's `points` become XP | A contract change: regenerate the OpenAPI file and the client |
| 3 | Weekly streak and earned freezes. The freeze bought with Points moves to slice 8 | None |
| 4 | More earn sources: payments, invoices, a commerce sale | None |
| 5 | Achievement rule types, tiers and personal quests | None |
| 6 | Referrals | Phone verification (#2571) and the date of birth (#3425) |
| 7 | Per-business points: earning rules, rewards list, expiry job, liability report, and the organisation admin page (ADR-0058 slice 3) | An accountant; the parent's view and off switch (open point 2) |
| 8 | Barrels Points: the platform programme and its catalogue, including the streak freeze purchase and its price | A lawyer and an accountant; the parent's view and off switch |
| 9 | Game notifications: bell and email, at most one nudge a week | The date of birth (#3425) |
| 10 | Partner-funded spending across businesses | Written legal advice (stage 3) |

The date of birth is built in #3425, outside these slices. It blocks nothing,
so it does not hold up a slice, but each default must be in place before the
feature it covers reaches production: the alias rule before the
`rewards-leaderboards` flag is turned on, the invite rule with slice 6, the
notification rule with slice 9, and the parent's view and off switch before a
person under 13 can be credited Points (slices 7 and 8).

## Consequences

- "Points" now has one meaning. The summary endpoint, the account app and the
  strategy text change their wording, and the API field rename in slice 2 is a
  breaking change to a generated contract with one known consumer.
- A person's status is permanent. Refunds, expiry and lapses can lower a
  Points balance and never a level. The one thing that lowers XP is a refund
  or cancellation of the action that earned it.
- Barrels takes on something it owes: unspent Barrels Points. It needs the
  liability report, a budget for perks and an accountant's view before
  stage 2.
- Sign-up does not change. The profile gains an optional date of birth
  (#3425), one more piece of personal data with its own line in the data map,
  the privacy notice, the retention table and the account-deletion step.
- Until a person adds a date of birth they get the kid-safe defaults. That is
  every account on the day this ships: a generated alias on leaderboards, no
  sending invites, no nudges and no individual analytics events. Referrals
  therefore depend on people adding a date of birth,
  and the profile page has to say why it is worth adding.
- Minors can hold something of value, so Barrels needs a way to link a parent
  to a child's account, which does not exist, and the lawyer's answer on
  minors before stage 2.
- The ledger gains three entry kinds and the `points` programme kind, and a
  daily expiry job that also sends the reminder.
- The bans become easier to test: no route accepts money for Points, stamps,
  XP or a freeze; no XP reader and no Barrels Points earning rule looks at an
  amount; a freeze purchase writes a
  `redeem` entry and nothing else.
- Spending across businesses is forbidden until the owner holds written legal
  advice. No agent builds, designs in detail or switches on stage 3 before
  then.
- Harder: two currencies must be explained on one page without making either
  look like money.

## Owner answers (10 December 2026)

1. **XP and refunds.** A refund or cancellation removes the XP that action
   earned. XP never decays and is never spent.
2. **Freezes.** The cap of 2 covers earned and bought freezes together.
   Buying with Points switches on when Barrels Points launch (slice 8);
   slice 3 ships earned freezes only.
3. **The week.** Monday to Sunday, Grenada time.
4. **Design for everyone, at all ages.** This replaces the 13-and-over rule.
   Every feature, including spendable Points, stamp cards, referral rewards
   and leaderboards, is open to all ages. People under 13 get kid-safe
   defaults: always an alias on leaderboards; no sending referral invites;
   no marketing or nudge notifications; a parent can
   see their Points activity or turn Points off.
5. **Date of birth (#3425).** The profile gets an optional date of birth, not
   asked at sign-up. An account with none gets the kid-safe defaults until
   one is added. Age comes from the date of birth, so the defaults end on the
   13th birthday. Only staff with a dedicated global key can change a date of
   birth so that an account becomes 13 or over; a person can always add it or
   move it younger. This replaces the "are you under 13?" question and the
   earlier ageing rule. Section 5 tightens this to close a self-unlock path:
   once a date has been set, any earlier date, and adding a date again after
   a removal, is staff-only; on an account with a parent link or "Points
   off", a first add that makes it 13 or over needs every parent with a link or switch, or
   staff; each parent has their own "Points off" switch, which outlives the
   link; a parent's link or switch ends at 13 only on a date that parent or
   staff approved; and no parent-link feature ships before parent
   verification is decided. #3425
   builds these, with tests.

## Proposed, awaiting owner confirmation

These are in this record and are not in #3416 or the answers above. They are
this record's reading, not owner decisions, until the owner confirms them.

1. A person under 13 can be invited, and the person who invited them is
   rewarded as for any other friend.
2. What "Points off" does: it stops new earning and spending and removes
   nothing already earned.
3. A freeze purchase counts as activity, so it restarts the 12-month expiry
   clock.

## Open points

1. **The price of a streak freeze** in Barrels Points, and whether it is the
   same for everyone. Decided in slice 8.
2. **The parent link.** Nothing links two accounts as parent and child
   today. Whatever the design, the link is confirmed from the child's account
   and audited (section 5). Needed before a person under 13 is credited
   Points. **This point is a gate:** section 5 assumes a verified parent, and
   no parent-link feature (link, view, "Points off", approval of a date)
   ships until how a parent is verified is decided here. Still to decide:
   - how a parent asks to be linked;
   - how a parent is verified as the child's parent;
   - how to handle a coerced link: an account with no date of birth counts
     as under 13, so an adult's account could be linked after a confirmation
     given under pressure. The linked account then watches its Points
     activity, and also holds a veto, because the adult cannot add a true
     date or end the link alone. The exit is Barrels staff, with keys 2, 3,
     5 and 6; how a person reaches staff, and what proof staff need, is to decide.
3. **Any further power for a linked parent.** None is given by this record
   beyond seeing Points activity, turning Points off, removing their own
   link, and approving a linked child's date of birth. Any other power is a
   new owner decision, made after the point above is settled.
4. **The law on minors** holding and spending Points and appearing on
   leaderboards. For the lawyer, before stage 2.
5. **The caps on Barrels Points earned** per day and per month. Set in
   slice 8.
