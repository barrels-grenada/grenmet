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
ground, ink text and blue links and actions. The homepage body is the
exception: it is colourful (see "Home page" below). Light is the default; dark follows
the device (`prefers-color-scheme`), with no switch. Every Barrels app supports light and dark following the device, with light
as the default look (ADR-0087).

**Colour.** Tokens are `--barrels-*` in `packages/ui/src/styles/barrels.css`,
available as `@barrelsgd/ui/styles/barrels`. The existing variable names
alias the shared roles, such as `--barrels-blue` for `--barrels-color-action`. Light:
ground `#ffffff`, ink `#111111`, muted text `#5c5c5c`, mist surface `#f5f5f5`,
line `#e3e3e3`, blue `#0a66ff` for the main action, link text `#0a57d6` (the
blue is too light for small text on white). Dark: ground `#0d0d0f`, text
`#ffffff`, muted `#c9c9c9`, blue lifts to `#4d94ff`; a label on the lifted blue
is the dark ground, not white (white fails contrast there). The homepage body
has seven more fills, each with its own text colour and the same in both themes:
yellow `#ffd02e`, coral `#ff8577`, sky `#a9dcff`, deep blue `#0a5cf0`, near-black
`#101014`, white (owner decision, 27 Dec 2026) and green `#5fd68a` (1 Jan 2027). They are for the bands, tiles
and circles of the home page only; every other page keeps the one blue. Mist and line have
derived dark values. Form field borders use the stronger `--barrels-field-line`
so the field edge meets 3:1. Use the blue for one main action per view; a
second action is an outline button. The homepage's Subscribe and Notify me
send buttons use `--barrels-color-green` (`#5fd68a`) and
`--barrels-color-on-green` (`#06230f`) across both themes and interaction
states. GMS warning levels use their own colours. Status messages keep ink text and carry
tone with a coloured rule; errors are never colour-only.

**Type.** Manrope, self-hosted as one variable file, at weights 400, 500, 600
and 800. Headings are 800 with tight tracking (`--barrels-tracking-heading`).
Sizes and line heights are the shared UI scale.

**Logo.** The upright cask (owner decision, 1 January 2027) has three shapes
in a 48 by 48 box: coral `#ff8577`, yellow `#ffd02e` and green `#5fd68a` in both
themes. The shared paths and colours live in `packages/ui/src/lib/shared-header.ts`.
The header and footer draw the mark inline beside the name, using one colour
in forced colours and print. The outlined Manrope lockup has a 179 by 48 viewBox,
with the word height 0.83 of the mark and a gap of 0.25 of its height.
Published files are in `apps/web/barrels/brand/` (`mark`, `mark-dark`,
`mark-white`, `lockup`, `lockup-dark`, `app-icon`). The SVG and ICO favicons
use the bare cask. The touch icon uses the app icon, a full-bleed near-black
square with the cask inside the maskable safe zone. **Open:** nobody has yet
checked for a similar mark in Grenada or the region.

**Home page (owner decisions, 27 and 30 Dec 2026).** Apps are grouped into four
bands, and the apps that are not open yet are circles you can push. This
replaces the store layout of #2701 (featured strip, shelves, listing by category
and store nav), and with it the rule that an empty category still shows. In
order:

- **Name and search:** "Apps for Grenada" and one search field, over a
  backdrop of app icons in the band colours (decoration, hidden from screen
  readers). Some pass behind the name (at 40%) and behind the search field
  (frosted, 84% of the ground colour), never in front of them, so the text keeps
  at least 4.5:1. Results show
  under the field while typing, from every tile and every coming-soon app.
  When there are no matches, the message includes the search terms and
  See all apps clears the field and returns focus to it.
- **Weather warning status:** above the apps in a rounded, neutral ink frame
  with a link to the Alert hub. The homepage differs from GMS `partToTell`:
  with the site's HTTP clock it drops ended parts and shows the strongest
  warning in force and earliest coming warning in the same item. English
  breaks ties in severity. Without a reliable clock it shows every distinct
  part in severity order with neutral times. Treat the clock as unreliable
  if an alert was sent over a minute ahead of it or all its parts ended more
  than a minute ago. Leave out translations and point to the Alert hub for
  additional parts. An omitted future part is more serious only if it
  outranks both the warning in force and the coming warning shown. Each block
  credits its issuer, lists its areas in the feed's own words (or says none
  are named) and shows readable issue, start and expiry times in
  Grenada time. The start is the
  later of CAP onset and effective. Sort items by the strongest level they
  show. Upcoming All Clear shows only by itself, with its start and no
  statement that danger has passed. An All Clear in force follows any
  warnings in the same alert and keeps its title and areas. Say that danger
  has passed only when a complete current check with a reliable clock has
  at least one relevant block and every relevant unexpired block is a
  readable All Clear in force with named areas. All Clear uses the green pair.
  Level chips keep their words and borders in print and forced colours.
- **Bands:** grouped by what a visitor wants to do: "Weather and news" (yellow),
  "Everyday life" (coral), "Travel" (blue) and "For your business" (green; owner decision, 1 Jan 2027).
  The Coming soon panel is light blue.
  Staff and internal apps are never tiles. One is open at a time and the first starts open. A band is
  a native `<details>`, so it works without scripts. Long names and titles
  wrap as the row grows. Filled controls have an inset outline in their own
  text colour. Controls on neutral surfaces have an offset blue ring.
  Closed bands are narrower
  than the open one. Each size has its own layout: on a phone the
  picture tile is on top with two tiles a row below it; on an upright tablet it
  stands beside two columns of tiles, as tall as all of them; from 64 rem
  (a tablet on its side, and desktop) beside two wider ones. A last
  row is always full. The first tile of a band is large and has
  a picture; the other tiles have an icon built from rounded bars and dots. The
  whole tile is the link. A tile can also be one page of an app ("Run an event").
- **The travel band** says that the services belong to the Grenada Airports
  Authority and that Barrels makes the software (ADR-0033), and uses no Authority
  or GMS logo. Under its tiles are two small links: the Authority's own website,
  and "Airport staff" for everybody, because the page does not know who is staff.
- **Coming soon:** the apps are a plain list with Notify me. The script draws them
  as dashed circles beside the chosen app's entry. Three to six circles is the aim, more than nine is a list.
- **Newsletter**, then the shared footer.

The header has the brand, the app grid and Sign in. Links to pages (Work with us,
Services, Contact) are in the footer, once (owner decision, 30 Dec 2026). The
footer is the brand beside three lists: Company, More, and Legal and privacy; on
a phone the lists sit in two columns.

**What shows is decided by the catalogue.** `AREAS` in
`apps/web/barrels/store.build.mjs` names the apps the page shows, with a line, an
icon and a colour. The status in `app-status.ts` decides where: live is a tile,
coming soon is a circle, anything else is left out. Not every catalogue app is
on the home page; the ones without a date stay out until there is something to
say about them.

**Top bar.** The app list shows each app's round picture above its name, the same
picture and colour as its tile. Sign in returns to the page the visitor was on;
once signed in, the picture (or initials) and the account menu take its place.

**Weather tile (ADR-0072, #2552).** The large first tile shows the first day the
GMS public forecast publishes (`GET /api/v1/wxproducts/public/forecast`), with
its day named, and says when there are no active warnings
(`GET /api/cap/latest-active`). The attribution to the Grenada Meteorological
Service is in the page without scripts, and the tile opens the GMS site, which
has all the days. If the forecast is unavailable the tile says so. The tile
points to the Alert hub while the check is pending or scripts are off.
The card opens for alerts or a failed check. One scheduler checks on return,
after sleep, every five minutes while visible and shortly after a part starts
or ends. Each feed gets one quick check 30 to 35 seconds after its first failure.
A good forecast is reused for up to 30 minutes. Try again beside the Weather
link immediately marks the warnings as pending and checks them. It also reads
the forecast if that feed failed or its last good read is at least 30 minutes
old. A press during a read queues one check. The press restarts the five-minute
timer, announces the warning result before any forecast result and returns focus
to the Weather link on recovery.
A pending, incomplete or failed warning check keeps earlier alerts with their
last check time and hides clearance guidance. A pending check withdraws calm
text and any clearance guidance in the live region. Only a current, complete
check with no active alerts confirms calm.

**Motion ([ADR-0087](../adr/0087-app-design-families-and-brand-architecture.md)).**
Motion only answers the visitor: a band opens, a tile gives under the finger, a
circle is dragged and the others make room. The one exception is the home page's
backdrop (owner decision, 30 Dec 2026): its icons pop in and bob, all of it over
within five seconds, then drift only as the page scrolls. Nothing loops. With `prefers-reduced-motion` there are no transitions and the circles
jump to their place.

Forms use plain fields with visible labels, inline messages tied
to each field by `aria-describedby`, and a polite live region for the result.
Optional analytics is consent-controlled: show a compact first-visit cookie
card with Read more, Accept and Deny. Center it on desktop; keep it within the
mobile viewport. On phones (below 640 px) it sits near the bottom edge: its
text (one line, plus a short note when the browser has turned analytics off),
then one row of two equal buttons at least 44 px tall. The page keeps room
beneath its content while the card is open, sized for the card with that note,
so nothing stays hidden behind it; Read more opens inside the card, which
scrolls if it is taller than the screen (#2636). Browser opt-out disables
analytics without counting as an explicit saved choice.

**Work with us and Services.** Both use blocks in the home page's colours
(`.offer` with a tone class). Services has four: our own apps first, then apps
and websites, IT support, and data, AI and training. Every service is named once,
there. Both open with the home page's moving pictures (the same backdrop and
rules). Work with us has our own apps, then bubbles to tap for what we can build,
each opening its group on Services or the contact form. It lists no clients: the
apps speak for themselves (owner decision, 30 Dec 2026). The bubbles grow as they
scroll into view, and stay still with `prefers-reduced-motion`.

**Notify me (#2495).** Each coming-soon entry's "Notify me" link opens an inline
form in the entry: a visible "Email address" label, the Turnstile check (it
appears only when the form opens), a "Notify me" submit and a "Close" button.
The link is a disclosure: `aria-controls` names the form and `aria-expanded`
follows it. Focus moves to the email field on open; a second click on the link,
Close or Escape closes it and returns focus to the link. The result line takes
focus, is announced politely and shows the focus ring in both themes. Every 202 shows the
same line, "Check your email to confirm. Follow the link in the email to
finish."; 404, 422, 429 and a dropped connection each have their own sentence,
and no message repeats the address. A failed sign-up keeps the typed address
and ties the result to the email field. One submission can run at a time.
The form and its messages use the same
`--barrels-*` tokens in both themes, and the form fits a 360 px phone. Without
JavaScript the link goes to the newsletter sign-up on the same page, and nothing
is sent. A build with no Turnstile site key leaves the forms out entirely (the
API would refuse every attempt): the entries keep the newsletter link, and the build
prints a warning.

**Next.** App pages follow in #2475.

Source: `packages/ui/src/styles/barrels.css` for tokens and `apps/web/barrels/`
(`home.css` for the home page, `style.css` for the rest). The level chips use the
public GMS warning colours. Mobile hides the secondary geographic label; keyboard
focus stays visible in either theme. Copy is draft until the owner edits it.

**Phone header (#2695).** Below 36rem (576 px) the header is one row of 44 px
targets: the lockup, the app grid and Sign in. Below 640 px the page starts 16 px
under the header (the desktop top padding is three heading lines) and the hero's
eyebrow, heading and lead sit 12 px apart.

**Barrels Games** (`apps/web/games`, `games.barrels.gd`) uses this lane: the
shared header, shared semantic tokens and Barrels blue for the one main action,
light by default and dark by the device. The Bingo projector (`/bingo`) is a
full-screen stage whose theatrical colours live in the game's own CSS modules
as content of the game, not app chrome; keep them out of the shell.

**Barrels Learn** (`apps/web/learn`, `learn.barrels.gd`) uses this lane with
Manrope. Its Plain colours come from `@barrelsgd/ui/styles/barrels` through
Learn’s semantic tokens. One blue action per step; right and wrong answers
are said in words and marked with an icon and an edge, never colour
alone. MYROTE is a client's course: its colours live in
`src/app/myrote/myrote.module.css` and stay on its pages, under the Barrels
header.
