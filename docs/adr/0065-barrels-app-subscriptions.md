# ADR-0065: Barrels app subscriptions

## Status

Accepted 22 November 2026 for **test mode only**. Built in slices: slice 1 (API:
plans, prices, subscriptions, Stripe reports) is in `src/billing`. The entitlement
link is decided here but **not built**: it needs its own slice and an owner go.
Live money stays gated by ADR-0027 ("Open before live money").

Status note, 8 Dec 2026: the decision above is unchanged. Production now has
`BILLING_STRIPE_LIVE_ENABLED=true` and the live Stripe secret names
(`BILLING_STRIPE_SECRET_KEY`, `BILLING_STRIPE_WEBHOOK_SECRET`,
`BILLING_STRIPE_PRICES`), checked by name only. A real live payment is not
verified here.

Amended 22 November 2026 (issue #1723, follow-ups to the slice 1 review): access is
the organisation role alone, not a global key; a repeat checkout resumes an open
Checkout instead of being refused for 24 hours; webhook rows are locked; live-mode
events are refused; an event for a row not yet written is retried by Stripe for two
hours rather than recorded; and same-second events are applied in order, not dropped. The amendments are in
the Decision section below.

Amended 23 November 2026 (studio Plan & billing screen, PR 1729 follow-ups): the two
organisation routes also accept the bookings studio session; the return URLs are per
organisation (the studio plan page); the trial is per organisation, not per plan. The
amendments are in the Decision section below.

Amended 24 November 2026 by ADR-0066: the entitlement link is decided there (an
access `source`, a separate paused state behind an off-by-default switch), and a
self-created business's trial starts at sign-up and ends at `trial_ends_at`, so
Checkout passes only the days left.

## Context

Barrels sells per-app subscriptions, Bookings first (owner direction, 22 November
2026). Organisations pay Barrels for an app, so Barrels is the seller of its own
subscriptions. The payments direction of 21 November keeps each business as the
seller of its own bookings and events, with the provider chosen per country, and
ADR-0027's 13 November note records that Stripe cannot onboard Grenada businesses.
Subscriptions are Barrels' own revenue, so they do not depend on that onboarding.

The 23 December 2026 delivery decision puts GAA and GMS work first. The Babydoll
relaunch on Bookings follows that work. The relaunch date is open. See the
[Scrum delivery plan](../scrum.md#product-vision-ch-17).

The existing billing code (`src/billing`) has Stripe Checkout for one configured
Price tied to a user, with no persistence, and the invoicing control plane. The
payments core (ADR-0027) is test-mode only and is built for bookings deposits and
events tickets, not for Barrels' subscriptions.

## Evidence

- **Facts:** `src/billing/gateway.py` has a Stripe Checkout adapter with no test-key
  guard; `src/payments/providers/stripe.py` refuses any non-`sk_test_` key before a
  request (high).
- **Facts:** owner decisions on 22 November 2026: Bookings XCD 30 a month; XCD only,
  with USD shown only as a converted note; Babydoll's first month free (high).
- **Facts:** the organisation routes gate app access with `org.organisation_app`
  (`src/organisations/entitlements.py`). A subscription must not change that until the
  entitlement link is approved (high).
- **Interpretation:** a separate `billing.app_subscription` table keeps the seller
  relationship apart from the payments ledger, which tracks money for other businesses.
  (heuristic, medium)
- **Uncertainty:** whether Stripe presents XCD prices on a New Zealand account for
  Grenadian customers. Unverified. The first check is creating the XCD price in test
  mode. If Stripe refuses XCD, the live rail is Republic Bank ePay or another
  provider, and this ADR is amended. (low)
- **Uncertainty:** whether Stripe's current API still returns `current_period_end` on
  the subscription or only on its items. The webhook reads both. (medium)

## Options considered

1. **Stripe Billing, subscription Checkout, separate app subscription table (chosen).**
   Uses the SDK already pinned, hosted payment pages (no card data here), and Stripe's
   own retries and dunning. Cost: Stripe fees per transaction, which ADR-0027 already
   requires stating before live mode.
2. **Reuse the payments ledger for subscriptions.** Would mix Barrels' revenue with
   money held for other businesses, and the ledger is append-only per intent. Rejected.
3. **Invoice-only billing through the invoicing control plane.** No card; slower cash.
   Kept as the second channel (`channel = invoice`), not built.
4. **Build our own recurring charge.** Needs card storage or a tokenisation scheme we
   do not have. Rejected.

## Decision

- **Seller:** Barrels sells its own app subscriptions. The Stripe account is Barrels'
  NZ account, and it is used for Barrels' subscriptions only. Businesses' own sales
  (bookings deposits, events tickets) stay on the payments core under ADR-0027.
- **Channels:** `stripe` (card, hosted Checkout, built) or `invoice` (column present,
  not built).
- **Test mode (default):** every Stripe call is refused with 503 unless the secret key starts
  with `sk_test_`. The refusal happens before any request. Live mode is the owner's
  switch `BILLING_STRIPE_LIVE_ENABLED` (built, off by default, see "Going live"): on,
  only `sk_live_` keys are accepted. Live money also needs the ADR-0027 live gate. Webhook events that Stripe
  marks `livemode: true` are refused with 503 before anything is written or recorded,
  so a live event is never applied by accident and can be delivered again later.
- **Access:** the checkout and listing routes are gated by the organisation role
  alone (owner or admin of the organisation). A superuser who is not a member gets
  404 (no bypass). No global permission key is used; see ADR-0044 for why
  organisation-bound keys would need a product entitlement that this slice does not
  have. The routes accept an account token or the bookings studio session (`app`
  claim `bookings`), and refuse any other app's token with 401. They do not require
  the `bookings` entitlement: the studio is where the app is bought, so an
  entitlement check would block the first purchase. The dependency is
  `require_org_role_session` (`src/organisations/dependencies.py`), used only here.
- **Resume:** a repeat checkout while a pending row exists returns that row's open
  Checkout Session (same id and URL). A session Stripe reports as expired cancels the
  pending row (`incomplete` to `canceled`), and a new row replaces it. A session
  Stripe reports as complete is refused (409) until the webhook moves the row. The
  session id is stored on the row (`checkout_session_id`, additive).
- **Currency:** XCD only for now. USD may appear as a converted note, never as a
  charge.
- **Prices:** `BILLING_STRIPE_PRICES` maps `plan_key:currency` to a Stripe price id.
  The plan's amount lives in `billing.plan_price` in minor units. Bookings is
  `bookings-monthly` at XCD 3000.
- **Return URLs (amended 23 Nov):** the success and cancel URLs are per organisation:
  `<BOOKINGS_APP_URL>/studio/<organisation slug>/plan?checkout=success|cancelled`.
  The service builds them from server settings; the request cannot set them. The
  global `BILLING_CHECKOUT_*` URLs are the fallback when the organisation has no slug
  or the bookings address is unset. The per-organisation URL has no
  `session_id` placeholder, so the plan page is meant to read the subscription state
  from `GET /billing/org/subscriptions`.
- **Trials (amended 23 Nov):** per organisation, not per plan. An
  `app_subscription_trial` grant (organisation, plan, `trial_days`) is the only source,
  and no grant means no trial, so the default for every business is 0 days. The
  global `BILLING_APP_TRIAL_DAYS` setting is removed (it gave every business the same
  trial). Babydoll's first 30 days are seeded by `src/bookings/seed.py`, create-only,
  so the trial is enabled by running the Babydoll seed once after the migration.
  Tradeoffs: a grant is an allow-list row in the database, not a Stripe Price or a
  second plan, so the Stripe dashboard does not show it, and there is no admin API
  to set one yet (a later slice can add one under `billing.manage`). A grant is used
  once per organisation and plan: a cancelled subscription does not earn another
  free month. An abandoned Checkout keeps its trial.
- **Entitlement link (not built):** a later slice may switch an organisation's
  `org.organisation_app` entitlement on an active subscription, behind an
  off-by-default flag. Until then no subscription changes app access.
- **States:** `incomplete`, `active`, `past_due`, `canceled`, `unpaid`, moved only
  through `src/billing/app_subscription_transitions.py`. A canceled subscription stays
  canceled. One live subscription per organisation and app (partial unique index).
- **Idempotency:** Stripe event ids are recorded in `billing.stripe_event` in the same
  transaction as their effect; repeats change nothing. An event strictly older than
  the last applied event is ignored. Stripe times are whole seconds, so a same-second
  event is applied in delivery order and is not treated as stale: a subscription's
  created and updated events often share a second, and dropping the later one would
  leave a paid subscription incomplete. The transition table settles the rest: a
  backward move is refused (a canceled row stays canceled) and a repeat status is a
  no-op. An event that names one of our rows (`app_subscription_id` metadata) when
  that row does not exist yet is not recorded and is answered 503, so Stripe sends it
  again, for up to two hours after Stripe created it; an older event is recorded and
  ignored with 200 so that rows from another environment do not retry for days. The row lookups for webhook events
  take a row lock (`FOR UPDATE`), so a concurrent pair for one subscription waits
  instead of hitting the unique index on `stripe_subscription_id`.
- **Bookings pricing (amended 10 Dec, #2898):** the 22 November flat XCD 30 is
  replaced for everyone at once. The price list is XCD 20 a month base, XCD 10 a month
  for every staff login beyond the first (front-desk logins included), and a flat
  Premium add-on of XCD 30 a month with 200 messages a month included (extra at cost).
  What Bookings already has stays in the base plan: email reminders, brand colour and
  the waitlist. Premium covers only new features: text and WhatsApp reminders, full
  branding (logo, own domain), multiple locations and marketing (rebooking nudges, text
  campaigns). Nothing that exists today is gated. Deposits and no-show fees, reports
  and commissions, packages and gift cards and the rewards stamp card are not Premium
  for now. Only teams with three or more logins pay more; a one-login business pays 20,
  down from 30. The one source of the amounts is `src/billing/bookings_pricing.py`,
  served by the public `GET /billing/public/plans/bookings` (optional worked `quote`);
  the web reads it and holds no price. Slices: (1) price model, calculation and
  endpoint; (2) Stripe wiring for the per-seat quantity and the Premium add-on, and the
  Premium entitlement, gating only features that do not exist yet; (3) the web plan page
  reads the endpoint, and the notice email goes out before the first new invoice. The
  `plan_price` row of `bookings-monthly` moves from XCD 3000 to 2000 by `bookingsplanprice20261212`
  (merged 12 Dec 2026) when the release deploys; running subscriptions keep their Stripe price until
  the owner moves them.
  Changing the live Stripe prices is an owner action
  (`docs/operations/bookings-pricing-runbook.md`).
- **Naming:** the domain is `billing`. The word "subscriptions" in routes is the
  product name; it does not belong to `src/subscriptions` (mailing lists).

## Consequences

- Barrels can take recurring XCD payments in test mode and see subscription status
  per organisation. Nothing grants access yet.
- Stripe test dashboard steps are required before the flow works end to end (listed in
  the PR and in `docs/api/contracts.md`).
- Live mode needs: the ADR-0027 gate, the XCD presentment check, the fee statement,
  the tax treatment for Barrels' own sales (accountant), and a reconciliation exercise.
- The older `POST /billing/checkout-sessions` route (the invoicing-era one-off
  Checkout for the signed-in user, `src/billing/service.py`) is **guarded now**: it
  is test-only in every mode: `create_subscription_checkout` in `gateway.py` refuses
  with 503 before any request whenever the live switch is on, and a non-test key while
  it is off (tests in `tests/billing/test_app_subscriptions.py`).
  It is not an app subscription: it creates no row and no `app_subscription_id`
  metadata, so its webhook events are not applied here. It stays for compatibility
  and must be removed or moved onto the app subscription flow before live mode.

## Going live

The live switch (`BILLING_STRIPE_LIVE_ENABLED`, default off, `docs/env.md`) is built,
and the deploy now passes it to the API: `deploy.yml` reads the production GitHub
environment variable and `docker-compose.deploy.yml` hands it to the `api` container.
`render-env.py` stops the deploy if `true` has no `sk_live_` key, and staging refuses
`true`. A live key with the switch `false` still deploys, with a warning: that is the
off state, and the API refuses the key, so checkout answers 503.
Flipping it does not clear the ADR-0027 live gate: the owner still settles the payout
route, the charge model, the tax and licence checks, the fee statement and a
reconciliation before live money moves. With the switch on, only `sk_live_` keys and
`livemode: true` events are accepted; the legacy `POST /billing/checkout-sessions` stays
refused with 503.

Owner steps, in order:

1. In the live Stripe dashboard (NZ account), create the live Product and a recurring
   monthly XCD price for `bookings-monthly` (3000 minor units, as in `billing.plan_price` at the time; 2000 once `bookingsplanprice20261212` deploys).
   Confirm Stripe accepts XCD presentment on this account first (open uncertainty above).
2. Create a live webhook endpoint at `https://api.<BASE_DOMAIN>/api/v1/billing/webhooks/stripe`
   with exactly these five events: `checkout.session.completed`,
   `customer.subscription.created`, `customer.subscription.updated`,
   `customer.subscription.deleted`, `invoice.payment_failed`. Keep its signing secret.
3. Set the production secrets: `BILLING_STRIPE_SECRET_KEY` (`sk_live_...`),
   `BILLING_STRIPE_WEBHOOK_SECRET` (the live `whsec_...`) and `BILLING_STRIPE_PRICES`
   (`bookings-monthly:XCD` to the live price id), and set the production variable
   `BILLING_STRIPE_LIVE_ENABLED=true` at the same time. With a live key and the switch
   off, the deploy warns and the API refuses the key.
4. Check that production has no app subscription rows from test mode. A test customer,
   session or subscription id is not valid in live mode, so such a row must be
   cancelled or removed by the owner before the switch is flipped.
5. Flip the switch, then watch the first live checkout and the webhook deliveries in
   Stripe and Sentry. To roll back, set the production variable to `false` **and
   redeploy**: changing the variable alone never changes the running API. After the
   redeploy, live keys are refused and live events return 503 (Stripe retries them);
   the deploy log warns that a live key is present with the switch off.
   While the switch is off, existing live subscriptions keep renewing at Stripe, but
   their live-mode webhooks are refused with 503 and Stripe retries them for about
   three days. After switching back on, replay the failed deliveries from the Stripe
   dashboard (Webhooks, then the destination, then its failed events) so renewals,
   payment failures and cancellations are recorded. If the switch stayed off longer
   than Stripe's retry window, reconcile each subscription by hand against Stripe.

**Amendment, 10 Dec 2026 (#2898, slice 2): per-seat quantity and Premium at checkout.** The Bookings checkout takes `staff_logins` and `premium` and sends Stripe the base price at quantity 1, a per-login price at quantity `staff_logins - 1` and a Premium price at quantity 1, each looked up in `BILLING_STRIPE_PRICES` (`bookings-monthly-extra-login:XCD`, `bookings-monthly-premium:XCD`). The amounts live only in `bookings_pricing.py`; the Stripe prices must match them, and creating them stays an owner step (runbook). Changing the quantity of a running subscription is not built.

## Amendment, 11 December 2026: live plan billing is on for Bookings

Owner decision, 11 December 2026. This amendment overrides the "test mode only" status above, "Live money also needs the ADR-0027 live gate" in the Decision, and "Flipping it does not clear the ADR-0027 live gate" in "Going live", for **Barrels' own app plan billing** only. The earlier text stays as the record of how the switch was built.

- **Live plan billing is intended and on for Bookings.** Production runs with `BILLING_STRIPE_LIVE_ENABLED=true` and live Stripe keys (`sk_live_`), as the "Going live" steps describe. `BILLING_STRIPE_LIVE_ENABLED` is the only live-mode switch for plan billing. It is not the only requirement: checkout also needs a matching key prefix, a `BILLING_STRIPE_PRICES` entry, the webhook secret and an organisation admin, and seat sync has its own `BILLING_SEAT_SYNC_ENABLED`. With the switch `false`, a call with a live key is refused with 503 (test-key calls still work), live-mode events are refused, and the rollback in "Going live" applies. Staging still refuses `true`.
- **What the ADR-0027 live gate still covers.** It no longer holds back the Bookings plan checkout, which charges Barrels' own subscription to a business through the Barrels Stripe account. It still governs the payments core (`src/payments`): the Stripe adapter there stays test-mode only (`sk_test_` keys; a live `PAYMENTS_STRIPE_SECRET_KEY` is refused with 503), as do Stripe Connect and Events paid tiers.
- **Deposits.** Bookings deposits taken through WiPay are still being tested; they are a payments core feature and are not part of plan billing.
- **Not verified here.** The docs cannot show that a real live payment has completed. Check the Stripe dashboard.

## Amendment, 14 December 2026: live Stripe recorded as on

Owner statement, 14 December 2026: live Stripe is on in production. This matches
the 11 December amendment above, which overrides the "test mode only" status and
the "live-mode events are refused" wording for Barrels' own plan billing; read the
older lines as the record of how the switch was built. The payments core
(`src/payments`) stays as the 11 December amendment describes. The repository
cannot read the production flag or key, so the check is an owner step in its own
issue ("verify live Stripe flag and key in production").
