# Barrels Events

Port **3009**. Package: `@barrelsgd/web-events`. Design lane: `docs/design/events.md` (read before UI work).

This file holds the rules in short form. How each part works (data layer, console shell, tickets, orders, door, settlement, team) is in [`docs/web/events-reference.md`](../../../docs/web/events-reference.md): read the section for the area you change before editing it, and update it in the same PR.

## Product boundary

- `/` is public discovery and community (mobile-first); `/dash` is the organiser console (desktop-first with a usable responsive summary).
- Keep attendee ticket purchase, staff scanning, Bingo and the in-event companion distinct experiences. The organiser loop is event setup, ticket sale, admission, settlement.
- Events data lives in the main API database (`events` schema); no Events-specific database secret. Keep API/auth workspace sources in the web Docker build.

## Invariants

- Public and community data comes from the Events API (`/api/v1/events/*`): reads in `src/data/events-api.ts` (server-only), writes in `src/data/actions.ts` (server actions). Never hand-write API types; use `@barrelsgd/api-client` and `lib/api.ts` (`apiOptions` gives a per-request client carrying the member's token).
- Sign-in is the one front door (ADR-0017, ADR-0086): `/sign-in` and `/auth/start` send people to auth.barrels.gd and `/auth/callback` redeems the handoff with the client secret; Events has no sign-in form or email-code route of its own. The session is app-scoped (ADR-0016): host-only `events_session` cookie, no shared domain.
- Client components run writes through `useMemberAction`; visitors are sent to `/sign-in?returnTo=…` with a full-page load (`goToSignIn`, `lib/navigation.ts`). Never link to `/sign-in` with `next/link` or `router.push`: `/sign-in` redirects to the account host, and a client fetch of that redirect fails the connect-src check. Expected 4xx show the API's message; others go to Sentry.
- `requireViewer(returnTo)` gates member pages; `getViewer()` gives a guest stand-in when signed out. The `events_listing` cookie (`data/event-choice.ts`) is used by `rememberedEvent(listings)` only while it is one of the organiser's current listings. The `/dash` console acts for one organiser: the member's choice is the host-only `events_organiser` cookie sent as `?organiser=`.
- A 404 from the API is `null`; any other read failure throws to `error.tsx`.
- Refusals the web must tell apart carry a stable `code` next to `detail`. Match on the code, never on the English wording.
- A new page under `/events/` must be added to `EVENTS_PAGES` (`proxy.test.ts` enforces it).
- The QR token comes from the API; never build or sign one in the web app. `/me/tickets/[id]` shows the QR as inline SVG (no `dangerouslySetInnerHTML`). Share links (`ShareActions`) take the full `https` event URL built on the server, never a path.
- **Bot check (#2349):** `TicketClaim` renders the Turnstile widget only when `NEXT_PUBLIC_TURNSTILE_SITE_KEY` is set and sends its token as the fourth `claimTickets` argument; with no key it submits without a token. The API checks only while `EVENTS_TURNSTILE_ENABLED` is on (docs/env.md).
- **Open Scan (#4002):** the `openScan` action (`data/scan-actions.ts`: `eventsOrgCreateScanJob`, organisation from the server, https link only) follows the single-use grant link with `goToScan`. No API tells the web whether the member holds `events.door.scan`, so a 403 removes the button and says why. Never store, log or report the link.
- **Volunteer links (#4003):** the link is https only, shown once with Copy and Share, never stored, logged or reported. A 403 removes the controls.
- **Checkout:** `pending_payment` with a `checkoutUrl` (http(s) only, `safeCheckoutUrl`) sends the buyer there with a full navigation (`goToCheckout`, `lib/navigation.ts`). `TicketClaim` keeps one `Idempotency-Key` per distinct basket, so a retry or double click reuses it and converges on one order. The member's token is server-only (never in the browser).
- **Images (F8):** never put a bucket URL in a page; stored images render via the same-origin `/files/{id}` route.
- **Orders and attendees (ADR-0044 S2):** `X-Barrels-Organisation` from `data/org-context.ts`, which resolves the organisation on the server from the member's organiser workspace; the browser never sends it. A 403 is `forbidden` and the page shows a no-access state instead of throwing. Money actions are server actions in `data/order-actions.ts`, each re-checking the session. Only `recordManualPayment` and `refundOrder` send an `Idempotency-Key` (`lib/use-idempotency-key.ts`: kept after a timeout or server fault, rotated after a refusal). `cancelEventWithRefund` uses the org-zone cancel; only an organiser with no organisation falls back to the legacy `/manage` cancel, and a refusal from the org zone is never retried through it.
- **Team and roles (ADR-0044 S3):** What the caller may do comes from the API, never from a refusal: Remove shows only when `is_admin_or_owner` (and on an owner row only for an owner), Take away only for a bundle the caller holds (`grantable`), and the viewer's own row (`is_self`) has no change controls. The roster shows display names only, never emails. The Owner role is offered only to owners. A 403 read is the no-access state, a 404 `notFound()`, a 401 throws to `error.tsx`; a missing session user id redirects to sign-in.
- **Settlement CSV** is a route handler that only proxies the API export with the member's token.
- Social safety is enforced by the API (`can_message`, blocks, approval groups); the UI only reflects it (`canMessage`, `canSend`). Every person surface offers report and block.
- Resident event suggestions are reviewed before publication.
- Treat settlement, exceptions, offline readiness, and auditability as primary organiser information rather than secondary reports.
- Tests build events with `src/test/factories.ts`; never reintroduce runtime fixtures for public data.
- Events data lives in the main API database (`events` schema); no Events-specific database secret. Keep API/auth workspace sources in the web Docker build.

## UI rules

- Default to Server Components; never pass functions (including icon components) from a Server Component to a Client Component.
- Use `@barrelsgd/ui` primitives and the `--events-*` / semantic tokens in `src/app/globals.css`; no hardcoded colours in components. Public prices show `EC$`; times are Grenada local (`src/lib/datetime.ts`).
- Theme (#2506 audit): Light only for now: the app has no dark palette and sets `color-scheme: light`. Adding dark is a design task, not part of #2506.
- **Console shell (ADR-0068):** `/dash` draws the shared `AdminShell` from `@barrelsgd/admin-kit` (never fork it; gaps go on #4444). Every `/dash` page wraps its content in `DashShell` and draws no `<main>`; navigation is `dashNavigation(event, hasOrganiser)` and never links to a screen that does not exist.
- Cloudflare Workers (ADR-0073, #2652): Detect Workers with `isCloudflareWorker()` (`src/lib/runtime.ts`); new server code must not use Node APIs workerd lacks. Runbook: `docs/operations/events-on-workers.md`.

## Read before you change

| Area | Reference section |
| --- | --- |
| `data/`, `lib/api.ts`, viewer, session, 404s, error codes, organiser choice | Data and auth |
| `components/dash/*`, `lib/dash-navigation.tsx`, `/dash` overview, `/dash/events` | Data and auth (Console shell) |
| `TicketClaim`, `/me/tickets`, paid tiers, `OrderStatus`, Turnstile | Tickets (E1); Paid tiers (N4b); Bot check |
| Door, Open Scan, volunteer links | Door (E2); Open Scan; Volunteer links |
| Outlet cash, settlement, cancel/postpone/refund | Outlet cash (E3); Settlement (E4); Cancel, postpone, refund (E5) |
| `ImageUpload`, logo, cover | Images (F8) |
| Orders, attendees, refund terms | Orders and attendees (ADR-0044 S2) |
| `/dash/team` | Team and roles (ADR-0044 S3) |
| Workers build | Cloudflare Workers |

<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
