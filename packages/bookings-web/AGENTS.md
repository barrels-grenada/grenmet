# @barrelsgd/bookings-web — agent context

The public booking flow (new booking form, slot picker, manage-a-booking page,
Turnstile widget) used by `apps/web/bookings`. Babydoll hosted it until 13 Nov 2026, when that site became static and its Book buttons started linking out.
Backed by Barrels Bookings (`apps/api/fastapi/src/bookings`, ADR-0024).

## Boundary: the host owns the server

- Components receive **data and action callbacks as props**. They never call
  the API, never import Server Actions, never read env, never use Next routing
  (`next/link`, `next/navigation`) and never carry a brand.
- The host app keeps `lib/booking-api.ts` (server-only, generated client) and
  its `"use server"` actions. It passes them in as `actions` (`BookingFlowActions`,
  `ManageBookingActions`). Action references serialise across the Server
  Component boundary; closures do not, so pass the token as an argument.
- `accountInvite` (`{ href }`, optional): the host passes it only to a visitor who is not signed in; after booking, the confirmation then shows "Keep your bookings in one place" with a "Create an account or sign in" link. It never blocks a booking, and its wording says only what the API does (see `apps/api/fastapi/src/bookings/AGENTS.md`, account link).
- `signedIn` (`SignedInVisitor`: name, email, phone, `signOutAction`) and `bookAgain` (`BookAgainChoice[]`: service id and last provider id): the host passes them only for a signed-in visitor and only from that person's own data. `signedIn` prefills the (still editable) fields and shows "Booking as <name>. Not you? Sign out" as a separate POST form beside the booking form; `bookAgain` shows shortcuts above the full service list (which stays), skipping services the business no longer offers; the provider shows only as "last time with ..." when the business has more than one, because the flow does not choose providers. Guests get neither.
- Host-specific values are props too: `managePath`, `calendarHref`,
  `studioName` (opt-in wording), `ManageLink` (defaults to a plain anchor),
  `turnstileSiteKey`. Nothing here names a studio or a channel.
- **Business contact options** (owner decision 15 Nov 2026) come from the API
  data, not from props: `storefront.contact` and `booking.contact`
  (`BookingBusinessContact`: phone, WhatsApp, Instagram, email, each null when
  unset; set in Studio settings). `components/business-contact.tsx` has
  `ContactStrip` ("Questions? Contact us", for near the top of a page; the host
  places it) and `ContactLinks`; `lib/business-contact.ts` builds `tel:`,
  `https://wa.me/<digits>`, `https://instagram.com/<handle>` and `mailto:` links
  and drops a value that cannot make a safe link. Only filled-in options show;
  with none, nothing renders and messages say "contact the business directly".
  WhatsApp and Instagram open in a new tab with hidden "(opens in a new tab)"
  text; every link is a 44px target (host CSS `.contact-link`).
- Failure classification lives here (`lib/booking-errors.ts`, `classifyFailure`).
  Messages that send people to the business say "contact the business"
  (`tellsToContact` recognises them and the API's cutoff text), and the flow
  and manage page show the contact links under them. The host's `failureFrom`
  maps a generated-client `ResponseError` to it; that mapper stays in the app
  so this package does not depend on the client at runtime.

- **Waitlist** (#2054): `components/waitlist-join.tsx` (join form and its emailed-code step, `use-waitlist-code.ts`), `lib/waitlist.ts` (`WaitlistActions`, `classifyWaitlistFailure`, the wording). `SlotPicker`'s `renderNoTimes` shows it. Host passes `waitlist` to `BookingFlow`; the package never calls the API. One join call at a time (a ref, not only the busy state). `SlotPicker` moves "today" on at the business's midnight while the page stays open (#2250).
- **Signed-in code step:** a signed-in visitor whose typed email is their own account email (`sameEmail`: case and spaces ignored) gets no emailed-code step; the button says "Request my booking" and the API takes the verified account as the proof. A refusal from the API (`email_unverified`) forces the code step and requests the code at once, with a fresh Turnstile token (#1969: a free booking from an address the business already has is refused the same way; the page never says it knows the person). **Asking is not a failure (issue #1951, item 4):** whenever a booking still needs a code, `CodeAsk` says so in neutral wording (a plain `notice`, `role="status"`) above the book button — up front for a service that needs one, and the moment the API says a signed-in person's address needs confirming. `email_unverified` therefore sets no form error, so the red "We couldn't book that" summary never appears for it and the typed details are kept.
- **Rules on the confirmation and manage page:** `lib/booking-policy.ts` gives the cancellation sentence from `cancel_cutoff_hours` (zero: "until it starts") and, while `pending_payment`, when the hold ends (`hold_ends_at`, business timezone).
- **Cancel with a reason:** the manage page asks "Reason for cancelling (optional)" (max 300, the business sees it) behind a confirm step. `ManageBookingActions.cancel(token, reason)` takes `reason: string | null` (null when blank). The result is a status line: "Your booking is cancelled. We have emailed you a confirmation and told the business."
- **Payment at booking** (Stripe test mode, #1372): `booking.payment`
  (`BookingPaymentSummary`) drives `components/payment-status.tsx` on the
  confirmation and the manage page: the state in words
  (`lib/booking-payment.ts`, `paymentLine`) and a "Pay now" link only while the
  payment is due and the URL is https (`safeCheckoutUrl`). Before leaving for
  the checkout it saves the manage path in sessionStorage
  (`rememberManagePath`); the host's `/checkout/return` page reads it back
  (`recallManagePath`, same-site paths only). The emailed-code step follows
  `service.due_at_booking_minor` (falls back to `deposit_minor`).

- **Business deposit, late fee, new clients, paused** (storefront and detail fields, all optional so older payloads render as before): `lib/booking-extras.ts` holds the wording (`businessDepositLabel`, `depositToPayLine`, `lateFeeLine`, `newClientsNote`) and `splitLinks`. With `deposit_collection: "business"` the service list shows each `deposit_to_business_minor`, and the confirm step, confirmation and manage page show `DepositToBusiness` (`business-deposit.tsx`): the amount, a "not through Barrels" label and the business's `deposit_instructions` as plain text (line breaks kept by host CSS; only plain http(s) addresses become links: `rel="noopener noreferrer nofollow"`, new tab, hidden hint; `PlainText` takes `linkNote={null}` for text that asks for no payment, such as a business's "about"). It shows only while the booking is pending or confirmed. `late_fee` is one line in `BookingRules`; `NewClientsNote` and the "New clients" tag come from `new_clients_only`. `accepting_bookings: false` is the host's to handle with `PausedNotice`; inside the flow `BookingFlow` watches every action and swaps itself for it on a `paused` failure (409 `BUSINESS_PAUSED`: `classifyFailure(status, detail, action, code)`; the host's `failureFrom` passes `codeOf(error.data)`).
- **Request paid after acceptance** (`pay_after_acceptance` on the storefront service and the booking): the form, confirmation and manage page say nothing is paid until the business accepts (`payAfterAcceptanceLine`, `payLaterLine`); once accepted (`pending_payment`) the pay button and "Pay by" deadline show.
- **Phone steps:** below `md` the flow shows Service, Time and Details one at a time (`use-booking-steps.ts` holds the step state, `booking-steps.tsx` the header, panes and foot bar). All state stays in `BookingFlow`; the three parts are `StepPane` wrappers that are `display: contents` unless the host CSS applies the phone layout (`.book-form[data-steps="on"]`, set only after the script runs, so a page without JavaScript shows everything). The only Book button is the form's own; the foot bar has Continue on steps 1 and 2 only. Time cleared on step 3 (slot taken, add-ons removed) returns to step 2. Choosing a service, day or time never changes the step; only Continue and Back do. `initialServiceId` (the host's validated `?service=`) preselects a service the business offers and expands its details on step 1; `initialDay` and `initialStartsAt` (`?day=`, `?time=`, parsed by `lib/booking-link.ts`) restore the rest. The flow writes those into the page link and keeps typed details in sessionStorage (`lib/booking-details-store.ts`, never the code). Spec: `docs/design/bookings.md`.

## Styling

- Class names only (`slots`, `btn`, `btn-solid`, `notice`, `summary`, `field`,
  `step`, ...). The host app supplies the CSS. No `--gm-*` tokens and no brand
  colours in this package. Service categories: `service-list.tsx` (`<details>` when two or more).

## Import paths

- `@barrelsgd/bookings-web/components/<name>` (`booking-flow`, `manage-booking`,
  `slot-picker`, `turnstile`, `business-contact`) and `@barrelsgd/bookings-web/lib/<name>`
  (`booking-form`, `booking-format`, `booking-errors`, `booking-types`,
  `business-contact`). No barrel.

## Client components

- `components/*.tsx` carry `"use client"`; they are interactive. Keep pure
  helpers in `lib/` free of React so they stay unit-testable without a DOM.

## Tests

- `pnpm --filter @barrelsgd/bookings-web test` (Vitest, jsdom). Component tests
  pass mock actions as props; they do not mock modules.
- Types for API payloads (`BookingPublicDetail`, `BookingStorefront`) come from
  `@barrelsgd/api-client`. Never hand-write an API response type here.

## Anti-patterns

| Anti-pattern                                                       | Fix                                                    |
| ------------------------------------------------------------------ | ------------------------------------------------------ |
| `import { cancelBooking } from "@/lib/booking-api"` in a component | Take the action as a prop in `ManageBookingActions`    |
| `process.env` or an env module in this package                     | Pass the value (e.g. `turnstileSiteKey`) from the host |
| `next/link` inside a component                                     | Accept a `ManageLink` prop from the host               |
| Brand hex colours or `--gm-*` classes                              | Use the host's class names                             |
| Re-exporting from the app's `@/lib/*`                              | Import the package path directly                       |
