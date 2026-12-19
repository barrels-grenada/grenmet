# Barrels Events

Port **3009**. Package: `@barrelsgd/web-events`. Design lane:
`docs/design/events.md` (read before UI work).

## Product boundary

- `/` — public discovery and community: home, calendar (`/events`), event
  pages, groups and meetups, profiles, network and messages. Mobile-first.
- `/dash` — the organiser console where promoters build and customise events.
  Desktop-first with a usable responsive summary.
- Keep attendee ticket purchase, staff scanning, Bingo, and the in-event
  companion as distinct experiences.
- The canonical organiser loop is event setup → ticket sale → admission →
  settlement.

## Data and auth

- Public and community data comes from the Events API (`/api/v1/events/*`):
  reads in `src/data/events-api.ts` (server-only), writes in `src/data/actions.ts`
  (server actions), snake_case → domain mapping in `src/data/api-mappers.ts`.
  Pure helpers (date windows, filter parsing) stay in `src/data/discovery.ts`.
  Never hand-write API types; use `@barrelsgd/api-client` and `lib/api.ts`
  (`apiOptions` gives a per-request client carrying the member's token).
- Sign-in is the one front door (ADR-0017, ADR-0086): `/sign-in` and
  `/auth/start` send people to auth.barrels.gd and `/auth/callback` redeems the
  handoff with the client secret; Events has no sign-in form or email-code route
  of its own. The session is app-scoped (ADR-0016): host-only `events_session`
  cookie, no shared domain. `lib/session.ts` `getSession()` exchanges it for an Events token;
  `data/viewer.ts` gives `getViewer()` (guest stand-in when signed out; cached per request, so the console shell and the page share one read) and
  `requireViewer(returnTo)` for member pages.
- Client components run writes through `useMemberAction`; visitors are sent to
  `/sign-in?returnTo=…` with a full-page load (`goToSignIn`, `lib/navigation.ts`).
  Never link to `/sign-in` with `next/link` or `router.push`: `/sign-in` redirects to
  the account host, and a client fetch of that redirect fails the connect-src check.
  Expected 4xx show the API's message; others go to Sentry.
- A 404 from the API is `null`; any other read failure throws to `error.tsx`.
- **404s and streaming:** `(public)/loading.tsx` begins the response before a page's `notFound()` runs, so that status is 200. `src/proxy.ts` therefore answers a full page load of `/events/<slug>` for a missing event (`lib/event-exists.ts`, answers kept briefly) with the server-rendered not-found page and status 404; client navigations (`RSC` header) keep the page's own `notFound()`. A new page under `/events/` must be added to `EVENTS_PAGES` (`proxy.test.ts` enforces it). Groups, organisers and people pages still answer 200 when missing.
- Refusals the web must tell apart carry a stable `code` next to `detail` (`ATTEMPT_EXPIRED`, `CARD_PAYMENT_UNAVAILABLE`, `EVENTS_NOT_ENABLED`, `ORGANISATION_NOT_REJECTED`, `UPLOADS_NOT_CONFIGURED`; `data/error-code.ts`). Match on the code, never on the English wording; raise it with `code=` on `EventsForbidden` / `EventsConflict`, or set `self.extra["code"]` in an exception subclass.
- The `/dash` console acts for one organiser: the member's choice is the host-only `events_organiser` cookie (`data/organiser-choice.ts`, set by the `switchOrganiser` action from `OrganiserSwitcher`, shown when they manage several) and is sent as `?organiser=`.
- **Console navigation (`components/dash/dash-shell.tsx`, `dash-navigation.tsx`, `dash-mobile-menu.tsx`, `lib/dash-navigation.ts`):** every nav item comes from `dashNavigation(event)`, a plain-data array that feeds both the desktop sidebar and the phone menu sheet (no icon components cross the server/client boundary; icons are looked up by section key). Each page passes its own `active` section key (`overview`, `events`, `build`, `tickets`, `orders`, `attendees`, `door`, `finance`, `team`, `settings`) and the signed-in `viewerName` from `requireViewer`. Event-scoped items (Tickets & capacity, Orders, Attendees, Door & box office, Finance) link into the event: the one in the URL, or on the overview, events and team pages the one the member last opened. That event is kept in the host-only `events_listing` cookie (`data/event-choice.ts`), written by the `rememberEventChoice` action from `RememberEvent` (a client effect, since cookies cannot be set during render) and read by `rememberedEvent(listings)`, which uses it only while it is one of the organiser's current listings. With no event those items link to `/dash/events` with a "Pick an event" hint, never a disabled span. Orders, Attendees, Door and Finance are ticketed-only: a non-ticketed event's links go to its editor with a "Ticketed events only" hint. Settings links to `/dash/settings` (`OrganiserSettingsForm`: name, bio and the public links, which `lib/organiser-links.ts` turns into the `/o/[slug]` icon links with `rel="noopener"`; plus the logo). The event selector links to `/dash/events` and shows the selected event's title. Support is `mailto:support@barrels.gd`.
- `/dash/events` uses the organiser API (`/manage`); members without organiser
  access see `NoOrganiserAccess`, which hosts `OrganiserRequestForm` (the `requestOrganiser` action creates an unverified organiser they own; `/dash` shows an awaiting-verification notice until a moderator verifies it). The `/dash` overview uses the same listings
  (counts, and the list with upcoming events first, soonest first, then recent past ones; `overviewOrder`). Ticket sales totals (tickets issued, admitted, cash at the till) are summed from the `getSettlementSummaries` rows, labelled as settlement figures; no online revenue is totalled because no API reports it yet. The Settlement panel lists the per-event summaries. The listing editor
  shows the listing's History (`ActivityPanel`, `getListingActivity`). No page
  renders the demo fixtures in `src/data/fixtures.ts`.
- **Tickets (E1):** event pages with `admission="ticketed"` render `TicketClaim` (free, registration and paid tiers). Claiming needs an Events sign-in (guests browse); quantity is clamped to `min(perAccountLimit - held, remaining)`. The price and the main button form one action block: fixed to the bottom of the phone screen (`max-lg:` classes, `ACTION_BLOCK_CLASS`), an ordinary block in the buy card from the laptop breakpoint. Until a quantity is picked the button reads "Choose how many tickets" (disabled) and the bar shows "From EC$…", so a disabled button is never unexplained. Share links (`ShareActions`) take the full `https` event URL built on the server, never a path. `/me/tickets` lists the member's tickets and `/me/tickets/[id]` shows the QR as inline SVG (`lib/qr.ts` builds the path from the `qrcode` catalog package; no `dangerouslySetInnerHTML`), the printable code and Cancel. The QR token comes from the API; never build or sign one in the web app. Tier editor ids are sent only when they are API UUIDs, so saving keeps issued tickets on their tier.
- **Paid tiers (N4b):** prices show as `EC$50.00` (`formatPrice` in `lib/orders.ts`). A basket with a paid tier is submitted through `claimTickets(slug, items, idempotencyKey)`: `TicketClaim` keeps one `Idempotency-Key` per distinct basket, so a retry or double click reuses it and converges on one order, and a changed basket gets a new key. The action returns a `MyOrder` (`toMyOrder`). `pending_payment` with a `checkoutUrl` (http(s) only, `safeCheckoutUrl`) sends the buyer there with a full navigation (`goToCheckout`, `lib/navigation.ts`). With no `checkoutUrl` (manual provider: the organiser records the payment) the form shows "Reserved, awaiting payment" with the hold expiry in Grenada time, tells the buyer to pay the organiser, and links to the order. `/me/orders/[id]` (Server Component, `getMyOrder`, 404 -> `notFound`) renders `OrderStatus`: awaiting payment (countdown to `payment_expires_at`, "Continue to payment" when a checkout link exists), confirmed (link to My tickets), expired (stock released, "Try again" to the event) and refunded. While pending it calls `router.refresh()` every 5 s, which re-fetches `GET /events/me/orders/{id}` on the server; React Query is deliberately not used here because the member's token is server-only (never in the browser). The wrapper is a polite `role="status"` live region; the ticking countdown is `aria-hidden`. Online-paid tickets cannot be self-cancelled: `TicketCancellation` hides Cancel and says to ask the organiser for a refund. The ticket API has no "paid online" flag, so the ticket page treats a ticket on a priced tier (matched by tier name against the event's tiers, `isPaidTier`) as online-paid; free tickets keep Cancel. 409s from ordering and cancelling are worded by `friendlyConflict` (`data/order-errors.ts`).
- **Bot check (#2349):** `TicketClaim` renders the Turnstile widget only when `NEXT_PUBLIC_TURNSTILE_SITE_KEY` is set and sends its token as the fourth `claimTickets` argument; with no key it submits without a token. The API checks only while `EVENTS_TURNSTILE_ENABLED` is on (docs/env.md).
- **Door (E2):** `/dash/events/[id]/door` (linked from the editor for ticketed events) renders `DoorConsole`: one text field that accepts a barcode scanner's keyboard input (it types the code and presses Enter) or a typed code, each scan sent with a fresh idempotency key through the `admitTicket` action; duplicate and invalid scans show the API's message ("Already admitted at HH:MM by …"). Counts and the door list come from the manifest and refresh every 15 s and after each scan; "Print list" prints the table (controls are `print:hidden`). The optional camera scanner (`door-camera.tsx`) uses the browser's native `BarcodeDetector` API where the browser has it, with no scanning library bundled; without it the keyboard field still works.
- **Open Scan (#4002):** the door page's `OpenScan` button calls the `openScan` action (`data/scan-actions.ts`: `eventsOrgCreateScanJob`, organisation from the server, https link only) and follows the single-use grant link with `goToScan`. No API tells the web whether the member holds `events.door.scan`, so a 403 removes the button and says why. Never store, log or report the link.
- **Volunteer links (#4003):** the door page's `VolunteerInvites` makes a link for one volunteer's one phone (`createVolunteerInvite` in `data/volunteer-actions.ts`: the event's open Scan job from the list route, a new job only when none is open, then `eventsOrgCreateScanVolunteerInvite`; the link is https only, shown once with Copy and Share, never stored, logged or reported) and revokes it in one tap (`revokeVolunteerInvite`). `listVolunteerInvites` loads the list on mount, so it survives a reload; revoked, ended and expired-unopened links are hidden. A 403 removes the controls.
- **Outlet cash (E3):** `/dash/events/[id]/outlet` (linked from the editor for ticketed events) renders `OutletConsole`: open a till with a float, sell tickets (cash received must equal the price total before the button enables; a per-attempt idempotency key makes a retry replay), close the till with a count. A sale redirects to `/dash/events/[id]/outlet/[orderId]`, the printable slips (QR from the API token, `print:hidden` controls). Amounts are parsed with `parseMinor` (`domain/money.ts`).
- **Settlement (E4):** `/dash/events/[id]/settlement` renders `SettlementReport` (discrepancies first, then tickets by channel, tiers and cash by till; dense tables, no charts). `Export CSV` hits `/dash/events/[id]/settlement/csv`, a route handler that only proxies the API export with the member's token.
- **Cancel, postpone, refund (E5):** `EventLifecycle` on the editor page (published events) postpones (date and times, sent as Grenada instants) or cancels behind a confirm dialog (`cancelEvent`, `postponeEvent`); the outlet screen's Refunds panel records manual cash or bank refunds (`refundTicket`) for refundable outlet tickets. Refunded tickets show as refunded on slips and in settlement.
- **Images (F8):** the organiser logo (`OrganiserLogo` on `/dash/settings`) and the listing cover (`EventEditor`) use `ImageUpload`: the `startUpload` action presigns through `POST /storage/uploads` (with `X-Barrels-Organisation` from the organiser's `organisationId`), the browser PUTs the file to storage, `finishUpload` confirms, then the file id is saved with the listing or `saveOrganiserLogo`. Stored images render via the same-origin `/files/{id}` route (proxy of the API's cached public redirect); never put a bucket URL in a page. Uploads need an organisation-linked organiser and configured storage (the API's 503 "Uploads are not configured" is shown as is). Public pages do not render the images yet.
- **Orders and attendees (ADR-0044 S2):** `/dash/events/[id]/orders`, `/orders/[orderId]` and `/attendees` read the org zone (`data/org-orders.ts`, `X-Barrels-Organisation` from `data/org-context.ts`, which resolves the organisation on the server from the member's organiser workspace; the browser never sends it). A 404 is `not-found`; a 403 is `forbidden` and the page shows a no-access state instead of throwing. Money actions are server actions in `data/order-actions.ts` (`recordManualPayment`, `refundOrder`, `cancelOrder`, `cancelEventWithRefund`), each re-checking the session. Only `recordManualPayment` and `refundOrder` send an `Idempotency-Key` (`lib/use-idempotency-key.ts`: kept after a timeout or server fault, rotated after a refusal); `cancelOrder` and `cancelEventWithRefund` send none, since order and listing state protect them (a repeat is 409). `cancelEventWithRefund(listingId)` always refunds in full with no fee; `cancelOrder` sends `initiated_by` (buyer or organiser) and the refund choice, and a reason is required only when "none" keeps online-paid money (`onlineMoneyLeft`). Refund terms (policy, deadline, fee) are edited in `refund-terms-fields.tsx` and worded by `lib/refund-terms.ts`; the "Barrels default" deadline saves null. `useReloadLock` locks the payment and refund forms after an uncertain fault until the order changes or the member confirms "I've checked the order". `cancelEventWithRefund` uses the org-zone cancel; only an organiser with no organisation falls back to the legacy `/manage` cancel, and a refusal from the org zone is never retried through it. Components: `components/dash/order-list.tsx`, `order-detail.tsx`, `order-actions.tsx`, `attendee-list.tsx`.
- **Team and roles (ADR-0044 S3, `/dash/team`):** one Server Component read (`data/team.ts` `getTeam`) of the role bundles (`organisationsListRoleBundles`, Events bundles only), the caller's capabilities (`organisationsMyTeamCapabilities`) and one roster page (`organisationsListTeamMembers`, 25 per page, display names only, never emails), with `X-Barrels-Organisation` from `data/org-context.ts`. What the caller may do comes from the API, never from a refusal: Remove shows only when `is_admin_or_owner` (and on an owner row only for an owner), Take away only for a bundle the caller holds (`grantable`), and the viewer's own row (`is_self`, marked "(you)") has no change controls. Role names and descriptions come from the bundle (`label`, `description`; `lib/team-roles.ts` `bundleCopy` is only the fallback for a grant whose bundle is not listed); each grant shows its UTC end date and "Given by" (`granted_by_name`) when known. Writes are server actions in `data/team-actions.ts` (`grantRole`, `revokeGrant`, `removeMember`), worded by `friendlyTeamError`. `inviteMember` (`POST /organisations/{id}/invitations`, `InviteMemberDialog`) shows to admins and owners (`viewer.canRemove`); the Owner role is offered only to owners, and a refusal shows the API's own sentence. A 403 read is the no-access state, a 404 `notFound()`, a 401 throws to `error.tsx`; a missing session user id redirects to sign-in. Components: `components/dash/team/`; tests beside them and `src/test/team-factories.ts`.
- Tests build events with `src/test/factories.ts`; never reintroduce runtime
  fixtures for public data.
- Events data lives in the main API database (`events` schema); no Events-specific database secret. Keep API/auth workspace sources in the web Docker build.

## Cloudflare Workers (ADR-0073, #2652)

`wrangler.jsonc`, `open-next.config.ts` and `scripts/build-for-workers.mjs` build the Worker (`pnpm run build:cf`, `preview:cf`); the Docker image stays the rollback for one release. Runbook: `docs/operations/events-on-workers.md`. Detect Workers with `isCloudflareWorker()` (`src/lib/runtime.ts`; true on workerd's user agent or `BARRELS_RUNTIME=workers`); new server code must not use Node APIs workerd lacks.

## Rules

- Default to Server Components; never pass functions (including icon
  components) from a Server Component to a Client Component.
- Use `@barrelsgd/ui` primitives and the `--events-*` / semantic tokens in
  `src/app/globals.css`; no hardcoded colours in components.
- Public prices show `EC$`; times are Grenada local (`src/lib/datetime.ts`).
- Social safety is enforced by the API (`can_message`, blocks, approval groups);
  the UI only reflects it (`canMessage`, `canSend`). Every person surface offers
  report and block.
- Resident event suggestions are reviewed before publication.
- Treat settlement, exceptions, offline readiness, and auditability as primary
  organiser information rather than secondary reports.

- Theme (#2506 audit): Light only for now: the app has no dark palette and sets `color-scheme: light`. Adding dark is a design task, not part of #2506.

<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
