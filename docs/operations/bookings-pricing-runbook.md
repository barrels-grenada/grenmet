# Bookings pricing: owner runbook (#2898)

**Status:** Active runbook (owner actions; nothing here has been applied yet)  
**Owner:** Barrels platform  
**Last updated:** 2026-12-12

Agents never touch live Stripe; these steps are the owner's. Amounts: `apps/api/fastapi/src/billing/bookings_pricing.py` (ADR-0065 amendment, 10 Dec 2026).

## Change the live Stripe prices

Slice 2 (the plan page and checkout quantity) is built; this step and the notice below are still the owner's, in that order: notice first.

1. Check test mode first: create the three prices in Stripe test mode and run a checkout.
2. In the live dashboard (NZ account), on the Bookings product create three recurring
   monthly XCD prices: base 2000 minor units; per extra staff login 1000 (used as the
   subscription item quantity, staff logins minus one); Premium add-on 3000.
3. Put the new price ids in the production `BILLING_STRIPE_PRICES` secret, then
   redeploy. The keys are `bookings-monthly:XCD` (the new base price: today it holds
   the old flat price id: **replace it before release**, because until then a one-login checkout charges the old XCD 30), `bookings-monthly-extra-login:XCD` and
   `bookings-monthly-premium:XCD`. Checkout sends the base at quantity 1, the extra-login
   price at quantity staff logins minus one (left out at 0) and Premium at quantity 1;
   a missing id answers 503 before Stripe is called, and the plan page hides checkout for a choice whose price is not listed. A repeat checkout with other options expires the old open session and makes a new one. The `bookings-monthly`
   `plan_price` row (read as `amount_minor` in the subscription list) is moved from 3000
   to 2000 by migration `bookingsplanprice20261212` when the release deploys; it changes
   no subscription and no Stripe id. Do not edit or delete the old Stripe price: existing
   subscriptions keep it until they are moved.
4. Move every subscription to the new items in one pass (everyone moves at once), with
   proration off, effective from the next invoice.
5. Check the first new invoice for a two-login business and a Premium one.

## Notice before the first new invoice

Who pays more: teams with three or more logins (XCD 20 + 10 for each login beyond
the first, against the old flat 30). Nobody else, unless they choose Premium: a
one-login business pays XCD 20, down from 30, and a two-login one pays 30, the same.
Email reminders, brand colour and the waitlist stay in the base plan; nothing that
exists today is gated. Send every Bookings business owner an email
at least 14 days before the first new invoice, stating the new prices and the date.
Do not move subscriptions before the notice date.

## Send the notice (owner-triggered; nothing sends it by itself)

The sender is `src/bookings/price_notice.py` (template `bookings-price-notice`). It mails
each active owner of a business with a paying Bookings subscription (Stripe subscription
id set; active, past due or unpaid), once per owner and first-invoice date, so a repeat
run queues nothing new. It is a **dry run unless `--send` is given**. A send is refused,
with nothing queued, when the first invoice is under 14 days away, or `EMAIL_RENDER_URL`
or `BOOKINGS_APP_URL` is unset (the template has no Jinja fallback). Suppressed
addresses are skipped and listed: reach those owners directly. Only subscriptions still
on the old flat price (no bought logins recorded, no Premium, created before 10 Dec 2026
UTC, the day before checkout sold the new prices; `NEW_PRICES_LAUNCHED` in the sender) are
mailed; one already on the new items, with Premium, or created on or after that date
(bought logins were only recorded from 11 Dec, so its plan is unknown) is skipped and listed as "contact directly", because the
letter's figures would be wrong for it. The output masks addresses (`a***@domain`);
add `--show-emails` to print them in full.

**Pick the date once.** A send is deduplicated per owner and first-invoice date, so a
send with a different date mails every owner again. The sender refuses a `--send` when
notices were already queued for another date; pass `--force-new-date` only for a
deliberate corrected notice.

1. Pick the first-invoice date, at least 14 days after the send.
2. Dry run in the production API container (from `apps/api/fastapi`), and check the list:

   ```bash
   python -m src.bookings.price_notice --first-invoice-date 2027-01-15 \
     --sender-first-name <name> --postal-address "<postal address>"
   ```

   It prints one line per recipient (business, masked owner address, staff logins, old
   and new monthly price, or why it is skipped) and the totals, and says if a send would
   be refused.
3. Preview the mail for a one-, two- and three-login business with
   `renderTemplate("bookings-price-notice", props)` (the `PreviewProps` in the template).
4. With the owner's approval, run the same command with `--send`. The notices go out
   through the outbox (delivery log: `notifications.outbound_email`).
5. Record the send date here before moving any subscription.

## Not built yet

Nothing in slices 2 and 3 remains except the owner steps above.

## Premium entitlement (built, nothing gated yet)

`app_subscription.premium` is set from Stripe's subscription events: true when the
subscription has the Premium price (`bookings-monthly-premium:XCD`) as an item, by this rule: **active only** grants it; **past_due keeps** a flag that was already on but never grants it (a trial whose first charge failed has no Premium); **trialing never** has it, and neither do unpaid or canceled. Premium includes paid messages, so it needs a paid status. Only `customer.subscription.*` events with items change it; an event without items, an older one, or a same-second tie keeps the stored flag. The
new features (text and WhatsApp reminders, full branding, locations, marketing) do
not exist yet; each must call `src.bookings.premium.require_premium` (402
`PREMIUM_REQUIRED`) when built. Email reminders, brand colour and the waitlist stay
in the base plan. The plan page words every Premium feature as "(coming soon)" until it is in `PREMIUM_FEATURES_AVAILABLE` (`src/billing/bookings_pricing.py`, served as `premium_features_available`); a feature joins that tuple in the same change that makes it call `require_premium`. When the owner moves old subscriptions to the new items, the next
subscription event sets the flag correctly.

## Seats follow logins (built)

Worker job `sync_bookings_seats` (every 10 minutes, `src/billing/seat_sync.py`) is **off until the owner sets `BILLING_SEAT_SYNC_ENABLED=true`: do that only after step 4 (every subscription moved to the new items, after the 14-day notice)**; it never writes to a subscription that lacks the new base price item (id and XCD 20 amount). When on it sets
the extra-login item quantity of each active or past-due Bookings subscription to its
active staff logins minus one (never below 0; zero removes the item). It reads the
item from Stripe first, so a repeat run changes nothing, and a Stripe failure is logged
and retried on the next run. **Proration is stated, not left to Stripe's default**: every seat change is sent with
`proration_behavior=create_prorations` (a change mid-period is prorated onto the next
invoice). The runbook only said proration is off for the one-off move of old
subscriptions, so this is an owner-visible choice. It acts in
whichever Stripe mode the configured key is in; agents only ever test it in test mode.

## Logins and invitations (built, #3460)

Owner decision, 11 Dec 2026: pay-as-you-grow. A business with an active subscription
may invite any number of staff and is billed for them by the seat sync. A past-due
business, and one with no subscription (a trial allows one login, the owner), gets 402
`LOGINS_REQUIRED` on a new invitation. A Stripe trial started through Checkout counts as active (paying). An owner-role invitation is exempt only while the business has no active owner (a replacement); otherwise it is limited like any other login, and an invitation is checked again when it is accepted. Businesses whose Bookings access was set by staff
(`manual`) and everyone already in a team are untouched. Premium: the live Premium price
stays held here until the first Premium feature ships; none exists, so nothing is gated.
