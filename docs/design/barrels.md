---
colors:
  background: "#ffffff"
  foreground: "#111111"
  muted: "#5c5c5c"
  surface: "#f5f5f5"
  line: "#e3e3e3"
  accent: "#0a66ff"
  link: "#0a57d6"
  dark-background: "#0d0d0f"
  dark-foreground: "#ffffff"
  dark-muted: "#c9c9c9"
  dark-accent: "#4d94ff"
---

# Barrels Grenada

Brand "Plain with a mark" (owner decision, 3 Dec 2026, issue #2475). A white
ground, ink text, one blue for the main action, and nothing else: app icons
carry the colour and the brand stays quiet. Light is the default; dark follows
the device (`prefers-color-scheme`), with no switch. Every Barrels app supports light and dark following the device, with light
as the default look (ADR-0087).

**Colour.** Tokens are `--barrels-*` in `apps/web/barrels/brand.css`. Light:
ground `#ffffff`, ink `#111111`, muted text `#5c5c5c`, mist surface `#f5f5f5`,
line `#e3e3e3`, blue `#0a66ff` for the main action, link text `#0a57d6` (the
blue is too light for small text on white). Dark: ground `#0d0d0f`, text
`#ffffff`, muted `#c9c9c9`, blue lifts to `#4d94ff`; a label on the lifted blue
is the dark ground, not white (white fails contrast there). Mist and line have
derived dark values. Form field borders use the stronger `--barrels-field-line`
so the field edge meets 3:1. Use the blue for one main action per view; a
second action is an outline button. Status messages keep ink text and carry
tone with a coloured rule; errors are never colour-only.

**Type.** Manrope, self-hosted as one variable file, at weights 400, 500, 600
and 800. Headings are 800 with tight tracking (`--barrels-tracking-heading`).
Sizes and line heights are the shared UI scale.

**Logo.** Mark A, "Bands": three stacked rounded bars in a 48 by 48 box, the
outer two ink and the wider middle one blue. On dark the outer bars are white
and the middle `#4d94ff`; on a blue tile all three are white. The lockup is the
mark, then the word "Barrels" in Manrope 800 at about -0.045em tracking. Files
are in `apps/web/barrels/brand/` (`mark`, `mark-dark`, `mark-white`, `lockup`,
`lockup-dark`, `app-icon`), with `favicon.svg`, `favicon.ico` and
`apple-touch-icon.png` at the site root. The site header draws the mark inline
so it follows the theme. The app icon is a full-bleed blue square with the
white mark inside the maskable safe zone. **Open:** the mark still needs a
careful final redraw and a check that no similar mark is in use in Grenada or
the region; treat the current files as working drafts until then.

**Store home (#2701).** barrels.gd is the Barrels app store (layout C, #2475),
built to the phone, tablet and desktop pattern of the Google Play and Apple
App Store web stores. The structure is taken, not their brand, colours, icons
or wording. The header carries the lockup, a search link, Work with us, Contact
and Sign in, or the picture and account menu once signed in. Below the page name and search field, a store nav lists
the sections (Featured, For you, For your business, Available now, Coming soon)
and the catalogue categories. On desktop (64 rem and up) the
nav is a left rail that stays in view; on phones and tablets it is one row of
links that scrolls sideways. The content then holds, in order:

- **Featured:** one card per live app with an address, weather first, in a row
  that scrolls sideways (about 85% of the width on phones, two cards on tablets,
  three on desktop). Previous and Next buttons are added by the script and
  scroll one card; nothing advances on its own. Each card shows the app's name,
  its category (or the weather headline) and its one line, and Open or Install.
- **Shelves:** "For you" (live apps for people) and "For your business" (live
  apps for businesses). The weather shelf was dropped in review (#2746): its apps
  already sit in the featured strip, in "For you" and in the Weather group.
  A phone shelf is a row of tiles that scrolls sideways. From 40 rem and 64 rem
  each shelf is a grid whose column count divides its tile count (for example
  ten tiles are 5 and 5), so every row is full and no column is bare. Each tile
  is the app's colour square and name, with its one line and Open or Install
  below; the whole tile is the target. An app with no address is text with no
  action. An empty shelf keeps its heading and says "Nothing here yet".
- **Available now:** the listing. Every live app appears here exactly once,
  grouped by category as rows; two groups side by side from 40 rem. Categories
  with no apps are not a heading and a gap each: they are one line,
  "Nothing here yet: " followed by the names, so nothing is hidden.
- **Coming soon:** every coming-soon app once, grouped by category, as a
  compact tile with "Notify me" (unchanged from #2495, including the bot check).
  Tiles per row follow each group's count: 2 across on phones, 4 on tablets and
  6 on desktop, stretched to the row. The Notify me form opens in a slot that
  takes a full row beneath the tile's row.
- Then "Put your business on Barrels" and the newsletter.
- **Search and the nav:** search hides the cards, shelves and rows it does not
  match, and the Previous and Next buttons of the strip are disabled at an end
  they cannot pass (and hidden when nothing overflows). A category link in the
  nav whose group the search has hidden is disabled until the search clears.
- **Skip link:** the first link on the store nav area skips the nav and lands on
  the first featured card.
- **Phones:** below 40 rem the lead line is hidden, so the first featured card
  sits on the first screen at 390 by 844 (checked in a browser, not only in CSS).

The shelves and the featured strip may repeat an app that is in the listing;
the listing is the one place each app is counted. Search filters all of them
and reports the count of listed apps only. Scroll areas are plain lists of real
links: they scroll with the mouse, the touch and the keyboard (Tab moves through
the links and brings each into view), and nothing hijacks the wheel or keys.
Reduced motion turns off the smooth scroll of the buttons. **Motion (amended 14 December 2026,
[ADR-0087](../adr/0087-app-design-families-and-brand-architecture.md)):** the
homepage body is in the Shop-style consumer family: playful and colourful, with
motion that answers the user (tap, swipe, scroll, hover). Nothing moves on its
own: no auto-advancing strips and no looping animation. `prefers-reduced-motion`
turns the motion off. The top bar is the Ecosystem shell (account-style header). The phone header and
cookie card from #2694 are unchanged. The bottom tab bar and the top menu of the
store pattern are not built yet: the store nav covers the same jobs. The "Weather in Grenada"
card on the home page (ADR-0072, #2552) shows the GMS public forecast and active
warnings, attributed to the Grenada Meteorological Service with a link to the
GMS site; GMS agreed on 17 Dec 2026. It reads `GET /api/v1/wxproducts/public/forecast`
and `GET /api/cap/latest-active` from the browser (`forecast.mjs`), and shows
the attribution and link without scripts. If GMS data is unavailable the card
says so and links to GMS.

Words: the action on a phone app is "Install" (it is added to the home screen),
and on a website "Open". No new colours: the store uses the Barrels lane tokens
in `brand.css` and the shared spacing and type scale. No new tokens.

**Layout before #2701.** barrels.gd is the Barrels app store (layout C, #2475).
The header carries the lockup, a search link, Work with us, Contact and Sign in
(Account). The home page had a search field, one featured card (Weather, "Know
before you step outside"), "Available now" as rows (app tile, name, summary,
Open; Get for a phone app) in a two-column grid on desktop, "Coming soon" as
mist cards with an outline "Notify me", a "Put your business on Barrels" panel
and the newsletter. Both lists are grouped by catalogue category; an empty
section or category shows "Nothing here yet" and is never hidden. App tiles
are simple line glyphs on a coloured square: blue, green, red or ink where the
launcher gives the app a strong colour, otherwise mist with a line; no emoji,
ratings or screenshots. The data is the shared catalogue
(`packages/ui/src/lib/app-catalogue.ts`), read at build time. "Work with us"
holds the company content (who Barrels is, services, our work, the client
boundary); services, contact and the subscription status page are unchanged.
No animation (superseded for the homepage body by the 14 December 2026 motion rule above). Forms use plain fields with visible labels, inline messages tied
to each field by `aria-describedby`, and a polite live region for the result.
Optional analytics is consent-controlled: show a compact first-visit cookie
card with Read more, Accept and Deny. Center it on desktop; keep it within the
mobile viewport. On phones (below 640 px) it sits near the bottom edge: its
text (one line, plus a short note when the browser has turned analytics off),
then one row of two equal buttons at least 44 px tall. The page keeps room
beneath its content while the card is open, sized for the card with that note,
so nothing stays hidden behind it; Read more opens inside the card, which
scrolls if it is taller than the screen (#2636). Browser opt-out disables
analytics without counting as an explicit saved choice. The footer keeps the
author's personal site link.

**Notify me (#2495).** Each coming-soon card's "Notify me" link opens an inline
form in the card: a visible "Email address" label, the Turnstile check (it
appears only when the form opens), a "Notify me" submit and a "Close" button.
The link is a disclosure: `aria-controls` names the form and `aria-expanded`
follows it. Focus moves to the email field on open; a second click on the link,
Close or Escape closes it and returns focus to the link. The result line takes
focus, is announced politely and shows the focus ring in both themes. Every 202 shows the
same line, "Check your email to confirm. Follow the link in the email to
finish."; 404, 422, 429 and a dropped connection each have their own sentence,
and no message repeats the address. The form and its messages use the same
`--barrels-*` tokens in both themes, and the form fits a 360 px phone. Without
JavaScript the link goes to the newsletter sign-up on the same page, and nothing
is sent. A build with no Turnstile site key leaves the forms out entirely (the
API would refuse every attempt): the cards keep the newsletter link, and the build
prints a warning.

**Next.** App pages follow in #2475.

Source: `apps/web/barrels/` (`brand.css` for tokens, `style.css` for use). No
GMS palette or assets. Mobile hides the secondary geographic label; keyboard
focus stays visible in the focus blue. Copy is draft until the owner edits it.

**Phone header (#2695).** Below 36rem (576 px) the header is two tight rows of
44 px targets: the lockup with Sign in at the top right, then Search apps, Work
with us and Contact. A conscious choice: Sign in is drawn at the top right but
stays last in the list and in the tab order, after the three links. The lockup
keeps room for it (4.25rem), and with enlarged text the word drops under the
mark instead of running under Sign in. Below 22.5rem (360 px) the second row
uses the 14 px body size so its three links share one row. From 36rem the
header is the usual single row. Below 640 px the page starts 16 px under the
header (the desktop top padding is three heading lines) and the hero's eyebrow,
heading and lead sit 12 px apart.

**Phone store page (#2695).** Below 640 px sections sit one 32 px step apart
(72 px from 640 px), and the featured card is a compact row at the app-row
padding (16 px): the app tile on the left, the app's name and summary on the
right, then the action, 44 px tall, on its own line. A conscious choice: the
headline ("Know before you step outside") is visually hidden below 640 px to
fit the compact row and stays in the page for screen readers (the owner has
been told and can reverse it). With the cookie card open, a 390 by 844 px
screen shows the page heading and the whole featured card. From 640 px the
featured card is the full card: tile, name, headline, summary, action.
**Barrels Games** (`apps/web/games`, `games.barrels.gd`) uses this lane: the
shared header, shared semantic tokens and Barrels blue for the one main action,
light by default and dark by the device. The Bingo projector (`/bingo`) is a
full-screen stage whose theatrical colours live in the game's own CSS modules
as content of the game, not app chrome; keep them out of the shell.

**Barrels Learn** (`apps/web/learn`, `learn.barrels.gd`) uses this lane with
Manrope and the `brand.css` values. One blue action per step; right and wrong
answers are said in words and marked with an icon and an edge, never colour
alone. MYROTE is a client's course: its colours live in
`src/app/myrote/myrote.module.css` and stay on its pages, under the Barrels
header.
