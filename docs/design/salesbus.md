---
colors:
  white: "#ffffff"
  ink: "#111111"
  surface: "#f4f4f4"
  rule: "#d6d6d6"
  muted: "#55595f"
  blue: "#0a66ff"
  stop: "#b42318"
  dark-background: "#0e0e0f"
  dark-blue: "#4d8dff"
---

# Salesbus

The van-sales app (ADR-0063, `apps/pwa/salesbus`, `salesbus.barrels.gd`). A
driver works down a route, records what each stop bought and the cash taken, and
closes the day with the totals. It is a Barrels product, so it uses the Barrels
**Plain** brand, the same palette and type as Shop Keeper (`docs/design/shopkeeper.md`),
set once in `apps/pwa/salesbus/src/styles/app.css`. No client marks, no `--gm-*`.

## Who and where

A van driver, outdoors, one hand on the phone and the other on stock. So:

- Controls are at least 56 px tall on the stop screens (44 px is the floor
  elsewhere), one action per row, the main action at the bottom of the screen
  where a thumb lands.
- Contrast is the Plain brand's: ink on white, white on blue, never grey on grey.
  Money and counts are 20 px or larger and semibold.
- Quantity is a stepper (minus, number, plus), never a tiny field. Prices and cash
  are typed with the numeric keypad (`inputMode="decimal"`), at 16 px or more.
- One screen at a time. Nothing needs a hover, a drag or a long press.

## Screens

1. **Sign in, choose a business:** one "Sign in with Barrels" button to
   auth.barrels.gd (ADR-0086), then the businesses that have Salesbus. After
   Sign out the next sign-in asks for a fresh credential.
2. **Today:** today's run for the chosen route: each stop in order with its
   status (Waiting, Done, Skipped). With no run yet, the business's routes, each
   with "Start today's run". "End of day" is always one tap away.
3. **Stop:** product lines (quantity stepper, price in force, editable), cash
   collected, an optional note, "Save stop" and "Skip stop" (with a reason). Saving
   twice never records twice.
4. **End of day:** stops visited and skipped, sales by product, total sales and
   cash collected, from the server's summary.
5. **Office** (laptop width, same app): create a route (a name and one stop per
   line) and read any day's summary. The screen column widens past 48rem.

## States

Every list shows loading, empty and error with "Try again". Without internet the app
opens on a "No connection" page that shows nothing read earlier; a screen that was
already open gets a banner saying that it may be old. A stop that could
not be saved stays on screen with its entries and a retry; nothing is dropped.

## Storage

`localStorage` holds the session token and the chosen business id (ADR-0086:
the session lasts 30 days, 14 idle); the access token stays in memory and the
sign-in attempt lives in `sessionStorage` for the round trip. A stop or a route that
is not saved yet is kept for the same person for 12 hours and deleted at sign-out.
Nothing in IndexedDB; the service-worker cache holds only the app's own files; offline selling needs its own decision
(#2670 is online only).
