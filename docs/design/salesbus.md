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

- Stop controls are at least 56 px tall. The price button and compact controls
  on screens up to 480 px tall use a 44 px minimum, which is also the floor
  elsewhere. The main action stays at the foot of the screen.
- Contrast is the Plain brand's: ink on white, white on blue, never grey on grey.
  Money and counts are 20 px or larger and semibold.
- Quantity is a stepper (minus, number, plus), never a tiny field. Prices and cash
  are typed with the numeric keypad (`inputMode="decimal"`), at 16 px or more.
- Each pane scrolls on its own when its content is taller than the screen.
  Names wrap beside the controls. Nothing needs a hover, a drag or a long press.

## Screens

1. **Sign in, choose a business:** one "Sign in with Barrels" button to
   auth.barrels.gd (ADR-0086), then the businesses that have Salesbus. After
   Sign out the next sign-in asks for a fresh credential.
2. **Today:** the run name, stops done and cash so far, then the stops in driving
   order along a line. A check marks a done stop, a separate mark identifies a
   skipped stop, and the blue number identifies the next stop. Each row opens its
   stop. "Other routes" returns to the route list when more routes are available.
   The list offers "Start today's run" or "Open today's run" for each route.
3. **Stop:** the stop name and "Skip stop". Tap a product's price to edit it
   with the decimal keypad. An empty or invalid price stays open for correction.
   The quantity stepper updates "Sold here". Enter "Cash taken" and an optional
   note, then tap "Save stop", or give a reason to skip. A done or skipped stop
   opens as a read-only record. "See the day's totals" appears after the last stop.
4. **End of day:** stops visited and skipped, sales by product, total sales and
   cash collected, from the server's summary.
5. **Routes:** create a route with a name and one stop per line.

## Three sizes

The business and account button share a header. The business button opens the
business list. The account button opens the signed-in details and "Sign out".
The layout follows viewport width, including when a phone turns on its side.

| Width | Today | Open stop | Tabs |
|---|---|---|---|
| Below 768 px | The route scrolls above the "Open …" button. | Replaces Today. The header shows Back, the stop name, its position and "Skip stop". Products and the optional note scroll above "Sold here", "Cash taken" and "Save stop". | At the foot on Today, End of day and Routes |
| 768–1279 px | Route on the left, next stop already open on the right. The selected row is highlighted. | One column of products. The footer places cash and note side by side, then the sum and "Save stop". Pick a different stop in the route pane. | In the top line |
| 1280 px and wider | Route on the left and "Today so far" on the right. The totals and product list refresh after every saved or skipped stop. | The middle pane fits two columns of products. The footer stays at its foot. | In the top line |

Run totals come from the server's summary. Today leaves cash out until the
summary arrives. The open form's "Sold here" is the preview of this visit.
On screens up to 480 px tall, the stop header and footer use less vertical
space. The wide footer puts the sum beside Save so there is more room to scroll
through products.

## States

Every list shows loading, empty and error with "Try again". Without internet the app
opens on a "No connection" page that shows nothing read earlier; a screen that was
already open gets a banner saying that it may be old. A stop that could
not be saved stays on screen with its entries and a retry. Reconnecting defers
re-reading products while the driver has entered work at the open stop.

## Storage

`localStorage` holds the session token and the chosen business id (ADR-0086:
the session lasts 30 days, 14 idle); the access token stays in memory and the
sign-in attempt lives in `sessionStorage` for the round trip. A stop or a route that
is not saved yet is kept for the same person for 12 hours. Sign-out asks before
deleting this work.
Nothing in IndexedDB; the service-worker cache holds only the app's own files; offline selling needs its own decision
(#2670 is online only).
