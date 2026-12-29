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

# Shop Keeper

The till app for shops (ADR-0063, `apps/pwa/shopkeeper`, `shopkeeper.barrels.gd`).
It is a Barrels product, so it uses the Barrels **Plain** brand: white, ink and
one blue, set in Manrope (`public/fonts/manrope-latin-wght.woff2`, SIL Open Font
License). It does not use a client's marks or `--gm-*` tokens.

## Colours

- `white` is the page. `ink` (#111111) is all text. `blue` (#0a66ff) is the one
  accent: the main button, links and the selected business. Text on `blue` is
  white.
- `surface` (#f4f4f4) gives a panel or a notice its background. `rule` (#d6d6d6)
  draws borders and dividers. `muted` (#55595f) is secondary text.
- `stop` (#b42318) is used only for a problem the person must read (a refused
  sign-in, a failed load). Never for decoration.
- Dark: the app follows the device (`prefers-color-scheme`). The page is
  `dark-background` (#0e0e0f), and the accent is lightened to `dark-blue` (#4d8dff)
  so text on it stays readable. Everything else inverts through the same names.

The colours are set once, in `apps/pwa/shopkeeper/src/styles/app.css`, as the
`--color-pwa-*` names that `packages/pwa-kit` reads. Light and dark both live there.

## Type and touch

- Manrope throughout, system fallbacks after it. Headings 24 px, body 16 px.
  Inputs are at least 16 px so iPhone does not zoom.
- Every control is at least 44 px tall, with a visible focus outline.
- On a phone, one screen at a time. A screen that replaces another fades in (pwa-kit).

## Screens

1. **Sign in:** an email step, then the 6-digit emailed code. The same reply
   for every address. A wrong or old code, a rate limit and no signal each get
   one plain sentence.
2. **Choose a business:** the businesses this person belongs to, with their
   role (Owner, Admin, Staff). A business chosen in this tab opens again after a
   reload.
3. **Sell:** search, then big tiles: "Other amount" first (dashed, for something that is not in
   the list, typed in a sheet), then the favourites, or all products while there are none. A
   product in the basket has a blue border and its count. The basket has one-tap quantity
   steppers. Cash step: the lines, the total large, quick amounts (exact, then 5, 10, 20, 50 and
   100 notes), change or "Short by".
4. **Receipt:** after a sale, the receipt as the server recorded it, Share (system share sheet
   where there is one) and New sale.
5. **Today:** net takings, sale and void counts, the day's receipts; a receipt opens with a
   confirmed Void. Empty and failed states are written out, never hidden.

## Three sizes

One line stands at the top: the business (tap it to change business) and an account button,
which opens a sheet with who is signed in and "Sign out". The notices that must be read stand
right under it. Signed out, the app shows only the sign-in screen.

| Size | Sell | Today | Tabs |
|---|---|---|---|
| Phone | Tiles in two columns. A bar above the tabs has the basket button with its count (opens the basket in a sheet) and "Charge XCD …". The cash step and the receipt replace the tiles. | The list; a receipt replaces it. | At the foot, under the thumb |
| Tablet, computer, phone on its side (768 px and wider) | Tiles on the left (two to four columns), the sale on the right: basket, cash step and receipt take turns there. Each side scrolls by itself, and the total and Charge stay at the foot. Under the cash step the tiles are off; under a receipt a tap on a tile starts the next sale. | The list, with the open receipt beside it. | In the top line |

## Storage

The session token and the chosen business id are in `localStorage` (ADR-0086), so a
restart of the home-screen app keeps the person signed in until the server ends the
session; the access token stays in memory. This tab's `sessionStorage` holds the sign-in
attempt for the round trip. The sale in flight is in `localStorage` per person and business
(owner decision, #3778), so it survives an app restart: no tokens or customer details,
deleted by a sign-out that has named it or when the app is opened after 24 hours. An unfinished
basket is kept the same way for 12 hours; a line whose price or VAT rule has changed since is taken
out and named. Nothing goes in IndexedDB or a URL, and the service-worker cache holds only the app's
own files. A test in `apps/pwa/shopkeeper` proves this.
