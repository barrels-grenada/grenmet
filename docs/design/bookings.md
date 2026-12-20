---
version: alpha
name: Barrels Bookings
description: Appointment booking for Grenada businesses — plain white paper, near-black ink, Barrels navy for primary actions, the business name carries the page and Barrels stays a quiet credit.
colors:
  ink: "#111827"
  secondary: "#4b5563"
  muted: "#6b7280"
  paper: "#ffffff"
  surface: "#f3f8fc"
  rule: "#d0d5dd"
  primary: "#15006b"
  focus: "#2478f2"
  sky: "#39a9f5"
  positive: "#00843d"
  negative: "#cc0033"
typography:
  display:
    fontFamily: Inter
    fontSize: clamp(28px, 5vw, 40px)
    fontWeight: 700
    lineHeight: 1.1
    letterSpacing: -0.02em
  page-title:
    fontFamily: Inter
    fontSize: 24px
    fontWeight: 700
    lineHeight: 1.25
  section-title:
    fontFamily: Inter
    fontSize: 18px
    fontWeight: 600
    lineHeight: 1.33
  body:
    fontFamily: Inter
    fontSize: 16px
    fontWeight: 400
    lineHeight: 1.5
  caption:
    fontFamily: Inter
    fontSize: 13px
    fontWeight: 500
    lineHeight: 1.4
rounded:
  md: 8px
  lg: 12px
  full: 9999px
spacing:
  unit: 4px
  gutter: 16px
  section-y: 40px
components:
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.paper}"
    rounded: "{rounded.md}"
  slot-free:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.lg}"
  slot-taken:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.muted}"
    rounded: "{rounded.lg}"
  status-confirmed:
    textColor: "{colors.positive}"
  status-cancelled:
    textColor: "{colors.negative}"
---

# Barrels Bookings

Public booking pages at `/{business}` and the staff studio at `/studio`. Both
use the shared Barrels foundation tokens from `@barrelsgd/ui/styles/globals`
(the same layer as `barrels.md`). The shared semantic classes (`bg-background`,
`text-foreground`, `text-muted-foreground`, `border-border`, `bg-primary`,
`ring-ring`) are the only colour route in components; the values above restate
them for agents. Source of truth: `packages/ui/src/styles/globals.css`.
Light mode only for v1.

Do not use the GMS `--gm-*` palette from `@barrelsgd/gms`. That palette is the
Grenada Meteorological Service brand, and a Barrels product must not inherit it.
This spec names the palette `colors` above only because the CSS-drift test
checks each value against the shared globals.

## Principles

- **The business leads.** On a public booking page the tenant's business name is
  the page title and the first thing read. Barrels appears as a small
  "Booking by Barrels" credit in the footer, and the shared Barrels header
  (ADR-0087: "Bookings, from Barrels", app grid, Sign in or account menu) on
  top; the business name stays the page heading. The tenant's logo, when one exists, sits beside the name.
- **Booking is one task.** Each step has one question: pick a service, pick a
  time, give your details, confirm. Show the chosen service and time in a summary
  on every later step, and keep the primary action in the same place.
- **Say what is open, not only what is closed.** A business with no online
  booking shows "Online booking is not open for this business yet." A slot that
  was just taken says so and offers the next free time. Never show a bare
  "unavailable".
- **Colour has jobs.** Navy (`primary`) = the one primary action on a page.
  `focus` = keyboard focus rings and large links only (its contrast on white is
  4.16, below AA for small text). `positive` and `negative` only with a word
  next to them ("Confirmed", "Cancelled"), never colour alone.
- **Phone first on public pages.** 375 px is the reference width. Targets are
  44 px or more. `/studio` is built for the phone first (a salon owner runs her
  day from it) with a persistent navigation on laptops.

## Layout

- Public pages: one column up to `max-w-2xl`, the business header on top, the
  step content, then the footer with the credit and a link to the business's
  own contact details.
- Studio: laid out like the staff portal (`apps/web/gaa-admin`) but in the
  Bookings lane colours (navy primary, white cards, the grey `bg-ground`).
  See "Studio" below.
- Spacing follows the shared scale (`spacing.unit` 4 px). Section gaps are
  `section-y` (40 px) on public pages.
- Business page, above the services: "About <name>" (h2, the business's own
  plain text with its line breaks kept, rendered through the package's
  `PlainText`) then "Our work", a strip of its photographs that scrolls inside
  itself (`aspect-[4/5]` frames, 160 px wide on phones and 192 px from `sm` up,
  corners `rounded.lg` 12 px, 16 px gutter, scroll snap, each photograph lazy
  and decorative). Neither section renders when the business has nothing there,
  and neither shows while it is paused.

## Booking page on phones (below `md`, 768 px)

The booking form is one page from `md` up and exactly as before. Below `md`
it shows one step at a time, because a business with many services made the
service list three screens long.

- **Steps:** 1 Service (and add-ons, when the chosen service has them), 2 Time
  (the day and time picker), 3 Details (the form, emailed-code step, rules and
  the Book button). Choosing a service, a day or a time never moves the step:
  only Continue and Back do. Continue is `aria-disabled` with the reason until
  the step's choice is made.
- **Service details:** the chosen service's row expands in place (one at a
  time) with its description (three lines, then a "Read more" button that says
  `aria-expanded`), duration, price, the payment line (`bookingRulesLine`), the
  new-clients note, its add-ons (names and prices, read only) and a "Full
  policy" disclosure when the business wrote one. The radio is described by the
  panel (`aria-describedby`). The panel sits beside the radio's label, never in
  it.
- **Remembered choices:** the service, day and time live in the page's own link
  (`?service=`, `?day=`, `?time=`, written with `replaceState`, so a reload or a
  shared link keeps them). Typed details (name, email, phone, notes, marketing)
  live in sessionStorage per business, for this tab only; the emailed code never
  does. A remembered time the business no longer offers is cleared and the
  step says so.
- **Header:** "Step 2 of 3: Time" as a heading (focus moves to it on each step
  change, and the page scrolls to it), three bars below it with
  `aria-current="step"` on the current one (the finished ones and the current
  one use the business accent), and a Back button of 44 px on steps 2 and 3.
  Back keeps every choice and everything typed.
- **Foot bar (steps 1 and 2):** sticks to the bottom of the screen with the
  chosen service on two lines (its name, truncated; then "45 min · EC$100",
  plus "due now" when known) and Continue beside them. Continue stays
  `aria-disabled` with a line saying what to choose first. Step 3 has no bar
  (the keyboard would cover a field): the form's own Book button is the only
  Book button.
- **Chosen-so-far line (steps 2 and 3):** one line above the step's content,
  "service · day and time", with an "Edit" link. On step 2 it goes back to
  step 1; on step 3 it goes back to step 2. On a phone the link walks the
  history this flow pushed, so the phone's Back stays in step.
- **Errors:** a taken time or removed add-ons return the person to step 2 with
  the message shown at the top as before.
- **No script:** before JavaScript runs, every section shows (the steps apply
  only once the script has run). Hidden steps are `display: none`.
- **Deep link:** `/{business}?service=<service id>` preselects that service,
  expands its details and starts on step 1 (nothing moves on by itself). A
  `day` and `time` in the link are restored with it. An id that is malformed, or
  that the business does not offer, is ignored.
- **Motion** (CSS only; transform and opacity; curves `--ease-out` and
  `--ease-in-out` in `booking.css`): the new step fades in and slides 24 px over
  220 ms from the right going forward and from the left going Back (also after an
  error return); the old step is simply removed. The bars fill with `scaleX`
  over 250 ms. The foot bar's summary line cross-fades 150 ms. Presses scale to
  0.97 over 140 ms (all widths). The confirmation draws a tick (400 ms) and the
  heading rises in at 300 ms. Reduced motion: 150 ms fades only, no slide, bars
  instant, no press scale.
- Styles live in `apps/web/bookings/src/app/booking.css` (`.book-pane`,
  `.book-bar`, `.book-dots`). No new colour token: the bars and button use the
  business accent and the shared `--border` and `--background`.

## Home page (`/`), version 2 (shop.app feel)

Settings › Profile › Home page: "Type of business" (`business_type`) and "Cover photo" (`cover_file_id`, upload purpose `booking-cover`, 5 MB, the same three-step flow as the logo) save with the profile and feed the home page type tiles and card photos. `types_available` comes from the API, and the page's `type` parameter is validated against `bookingBusinessType`.

Calm, large and rounded, in the manner of shop.app (structure and feel only,
never its name, marks, purple or images). The page sits on a near-white ground
(token `--color-ground`, `#fbfbfc`, class `bg-ground`, declared in the app's
`globals.css`). Content is big rounded cards: radius 36 px on phones and 44 px
(hero) or 40 px (rail cards) from md up; 26 to 28 px for tiles and inner
panels; pills for search, buttons and navigation. Ink is `foreground`
(`#111827`). Only new token: `--color-ground`; the per-type fills are a
documented map (below).

- Search: one floating pill (60 px phones, 64 px md up, `shadow-lg`), sticky at
  the top (`top-4`; `scroll-padding-top` keeps focused content clear), full
  width on phones, about 512 px centred from md up. A plain GET form (`q`,
  hidden `category` and `type`) with a real submit button (arrow, named
  "Search"). Placeholder "What do you want to book today?".
- Compact type row (md up only, nav "Business types"): a 30 px colour dot and a
  word per type, "All" first; the chosen one is bold and underlined.
- Hero: one navy (`bg-primary`) card, content bottom-left: h1 "Book any
  appointment in Grenada" (38 px phones, 64 px md up, weight 800), a line, and
  a white "Find a business" pill to `#businesses`. Two soft blurred shapes drift
  inside it (aria-hidden). The sentence "Pick a business below, or open the
  booking page the business sent you." sits under the card. Exactly one h1,
  first.
- "Businesses to book" (h2): a horizontal scroll-snap rail of tall cards
  (316 x 470 px phones, 330 x 500 md up), one link each. The fill is the
  business's brand colour when `pageAccent` accepts it (4.5:1 against white, so
  white text is safe), else neutral ink. Inside: logo in a small white circle
  if there is one, the name (30 to 32 px, 800, white), "category or type, city"
  in plain white. When `cover_url` is a safe https address (no username or
  password) the photo fills the top area behind the logo, name and line, under a
  `foreground` scrim at 70% (white text clears 4.5:1 on any photo; the photo is
  decorative, 26 px corners, 12 px above the bottom area, and a failed load falls
  back to the brand fill). The bottom area is the business's featured services
  (`featured_services`; the first two show as white 26 px tiles with a dark price
  pill, the name in two lines at most, and "N min"; one service fills the width)
  or, with none, a white panel with the short description and a "Book" pill
  (decoration). Tiles and panel are plain text inside the card's one link.
  Pagination links sit under the rail. The storefront page shows the same cover
  as a banner above the name: `aspect-[2/1]`, max 220 px phones and 280 px md up,
  rounded 16 px, no banner without a safe cover.
- "Types of business" (h2, nav "Browse by type"): solid tiles, a white label
  top-left (19 px bold) and the type's white stroke icon bottom-right, 2 columns
  phones (118 px, radius 26) and 6 columns md up (140 px, radius 28). Only
  types from the API's `types_available`, "All" first (ink). The chosen tile has
  a white inner ring and `aria-current="page"`. A tile keeps `q` and clears
  category and page. With no types the whole block (heading included) and the nav link to it are left out. The free-text
  category chips are gone from the page; `category` still works in the address,
  the search form and the page links.
- Type fills (white text; contrast against white): beauty `#c2185b` 5.87, hair
  `#5e35b1` 8.02, health `#0d4a8f` 8.77, fitness `#b23c00` 5.93, auto `#37474f`
  9.65, home services `#00695c` 6.61, lessons `#1b5e20` 7.87, professional
  `#283593` 10.39, tours `#006064` 7.35, events `#8d6e00` 4.81, other `#4e342e`
  11.32, All / ink `#111827` 17.74. One source: `lib/business-type-colours.ts`,
  checked by its test.
- "Run a business?": ink card, radius 36, white "Open the studio" pill.
- Navigation: the shared header (`components/bookings-header.tsx`, ADR-0087)
  sits on top of the home page and of every business page: the Bookings mark
  linking home, the app grid and, at the end, "Sign in" (`/auth/start`, back to
  the same page) or the account menu. The pages are light only; the header
  adds no theme switch. Phones get a floating bottom pill with icons only
  (Home, Types of business, For businesses; 48 px targets, the current one on
  a grey pill, each with an `aria-label`). From md up a fixed left rail
  (vertically centred pill of the same icons); the page keeps left padding for
  it. "My bookings" is added once the account app's address is a typed
  setting here.
- Motion (CSS only, transform and opacity only, all inside
  `prefers-reduced-motion: no-preference`): the hero fades and rises 12 px over
  400 ms, then rail cards and type tiles follow 50 ms apart (first six); two
  blurred shapes drift 26 to 30 s inside the hero; the rail scrolls smooth;
  press feedback scales to 0.97 over 120 ms on cards, tiles and pills; a 2 px
  hover lift only under `(hover: hover)`; pages cross-fade with
  `@view-transition { navigation: auto }` (no named elements). Focus rings use a
  2 px offset so they show on white and on saturated fills.
- Studio, Settings > Profile > Home page: "Type of business" (a select with
  Not set) and "Cover photo" (upload, preview, remove; JPEG, PNG or WebP, up
  to 5 MB), saved with the profile.

## Studio (`/studio`)

The business side, run from a phone as much as a laptop. The layout pattern
follows the Met Service admin portal: persistent navigation, a page header
with the title and the page's actions, content in cards. The colours do
not: the Studio uses the Bookings tokens only, never `--gm-*`.

- **Today** (`/studio/<business>`, #4451; owner-approved preview 19 Dec 2026).
  A narrow centred column (`max-w-2xl`) in this order: bookings waiting to be
  confirmed (a `warning`-tinted card, Confirm in place for owners and admins),
  today's agenda (no free time: the API has no staff-callable read for it),
  then the week's numbers as three kit `StatTile`s with their change written
  out. A section with no data stays out; nothing is sample data. Left out until
  the API has them: free slots, new customers and a booking-source breakdown.
  Today is the first navigation item and phone tab and carries the waiting
  count.
- **Shell** (`components/studio/studio-shell.tsx`, drawn by
  `studio/[orgSlug]/layout.tsx`). The studio is on the shared admin kit
  (`@barrelsgd/admin-kit`, ADR-0068, `docs/web/admin-kit.md`): the Met Service
  portal layout in the Bookings colours. Laptops: an inset collapsible sidebar
  with the business name and a navy "B" mark on top, grouped navigation
  (Bookings: Today, Agenda, New booking; Business: Services, People, Customers, Settings, Plan &
  billing; Your page: View my page, which opens in a new tab), and the signed-in person with Sign out at
  the bottom; a slim top bar with the sidebar toggle, search (command palette
  fed by the same navigation) and, for owners and admins, New booking. Phones:
  the same top bar (sticky, with the business name, which links to Today; it pads for the notch and the home indicator, `viewport-fit=cover` on the studio only) and a bottom tab bar of Today, New booking (owners and admins), Services, Customers and More, which opens the sidebar as a sheet. The bar sits in thumb reach and pads for the safe areas; it is hidden from md up. The body does not bounce or pull to refresh. The waiting count is Today's
  badge. Targets are 44 px or more, the current item carries
  `aria-current="page"`, and the page keeps bottom padding so the bar covers
  nothing. New booking and Plan & billing are for owners and admins only.
  Light only: there is no theme switcher and no layout controls, because the
  studio's surfaces have no dark values. The organisation picker (`/studio`)
  uses a plain frame (name, Sign out).
- **Page pattern** (the kit's `PageHeader`, `studio-ui.tsx`). Each page: one
  h1, a one-line description where there is one, and the page's actions on
  the right (they wrap under the title on phones), then cards (radius 12 px,
  ringed with a hairline) on the white content surface. New booking is not a
  page action: it lives in the shell's top bar. Lists are rows with a 56 px tap area
  inside a card. Press feedback is a 120 ms colour change
  and nothing else; no animation.
- **Blocked time** (agenda, #1978). A block is a time-off exception, not a booking: a dashed outline on the muted surface, the words "Time blocked for <person>", the reason (or "No reason given. Customers cannot book this time."), no status badge and no link. Owners and admins block a time from "Block this time" (the day view, and each day in week view) and undo it with "Remove block". The dialog says that a block stops new bookings only: existing bookings in that time stay where they are, and the owner moves or cancels them by hand. It lists the bookings on this agenda that overlap the typed time for the chosen person (cancelled ones are left out) and updates as the times change. A block over several days reads per day: "All day" on a day wholly inside it, "From 6:00 PM" on its first day, "Until 9:00 AM" on its last. Blocks are shown for active people only.
- **Booking requests** (Settings > Profile area, its own Save): "Unconfirmed
  requests expire after" (1 to 168 hours, or "Only at the start time", saved as
  null; default 24) and "Most upcoming bookings one customer can hold online"
  (1 to 20; default 3), with two plain help lines (the request cancels itself
  and the customer is emailed; customers at the limit are asked to contact the
  business). Needs confirming adds one plain line under its heading when the
  list has rows, and each row shows "Expires in N h" or "Expires in N min"
  ("Expiring now" once past) only when it is certain: agenda items carry no
  request time, so a set window shows nothing and only "Only at the start
  time" counts down to the start.
- **Appointment reminders** (Settings > Payments, under Booking requests, its
  own Save): a "Reminder" select, "2 hours before", "12 hours before", "24
  hours before" (default) or "48 hours before", with one help line (one
  reminder per booking; a booking already reminded is not reminded again).
- **Agenda** opens with "Needs confirming (n)": bookings with status `pending`
  (the business has to answer) from two weeks back to 47 days ahead, each row
  customer, service, day and time, linking to the booking where Confirm,
  Change time and Decline are. With none it reads "Nothing waiting." The block
  says what it covers ("Covers the last 11 weeks and the next 6 weeks"): two
  agenda reads of 62 days each (the API's limit), so a request older than 11
  weeks, or later than 6 weeks ahead, is not listed or counted. When more than
  100 per window exist it says "Showing n of m". The same
  count sits on the Today navigation item. The count is read on a full page
  load and again after Confirm, Decline or Change time; it does not update
  while browsing between pages, and there is no polling for now. "Awaiting deposit" is not listed:
  that waits for the customer.
- **Requests paid after acceptance** (a business that confirms by hand, or a
  new-clients-only service). The customer pays only once the business accepts.
  - Studio, request waiting: neutral chip "Deposit EC$50 after you accept" (card)
    or "Deposit EC$50 to you after you accept" (paid to the business), and on the
    booking a plain line "Nothing has been paid yet. When you confirm this
    request, the customer is emailed to pay ...".
  - Studio, after Confirm with a card payment due: warning badge and chip
    "Accepted, awaiting payment" (the status badge stays "Awaiting deposit"),
    with "Expires soon" first when the payment window is closing. The result
    line reads "Request accepted. The customer was emailed to pay; the booking
    is confirmed when the payment arrives and released if it does not. To take
    the acceptance back, use Cancel booking." With no online pay link it reads
    "Accepted, but the online payment link could not be created. Tell the
    customer how to pay." A second Confirm, or one inside 30 minutes of the
    start, shows the API's own sentence, never the generic conflict text.
    If online payment went off after the request was made (the payments
    entitlement or the collection changed), Confirm turns the deposit into one paid
    directly to the business, so the booking follows the direct-payment path: no
    card payment, nothing shown as paid. The studio says: "Confirmed. Online payment
    is not on for this business any more, so the customer was not asked to pay by
    card. Agree how the deposit is paid, then use Mark deposit received once it is."
    The confirmation shows "Deposit to pay" with the business's instructions, or
    "will tell you how to pay this deposit directly" when there are none; the manage
    page shows the amount to pay the business and no payment summary. If the payment cannot start, the request
    stays pending: "The payment could not be started ... Press Confirm again; if it
    keeps failing, cancel the request."
  - Customer, before acceptance: service row "Deposit EC$50, paid after your
    request is accepted"; form "Nothing to pay now. This is a request: if
    <business> accepts it, we will email you to pay a deposit of EC$50 (the rest
    is paid at the business)."; confirmation and manage page "Nothing to pay
    yet. We will email you when <business> accepts. You pay then (EC$50)." No
    Pay now button and no hold line. A deposit paid to the business reads the
    same way and shows no payment instructions yet.
  - Customer, after acceptance: status "Accepted, waiting for your payment",
    "<business> accepted your request. Pay EC$50 to confirm your booking.", the
    Pay now button and "Pay by <day, time>. Your time is held until then; after
    that it is released and the booking is cancelled." Change time is replaced
    by "Pay first, then you can change the time."; Cancel booking stays.
  - "The business confirms this booking, so it stays a request until they do"
    shows only while the booking is still a request.
- **Customers** is a search box (name, email or phone; a GET form, so it works
  without scripts) above one card of rows. Each row: the name, the phone as a
  `tel:` link (44 px), the email, then Bookings, Last visit and Next booking
  with their labels. Rows stack on a phone and sit in three columns from `md`.
  Empty: "No customers yet. They appear here after their first booking."
  Fifty a page, with "Previous customers" and "More customers".
  Every member sees it. The search is personal data: it is never part of a
  sign-in return address, and a failed read is reported without its query
  string. The API allows 30 reads a minute per person (the page forwards the
  visitor headers), and an `offset` outside 0 to 100000 starts from the first
  page. No detail page, export or editing yet.
- **Booking detail** has Call (`tel:`) and WhatsApp (`https://wa.me/<digits>`,
  new tab). WhatsApp appears only when the number normalises
  (`lib/phone.ts`): a leading `+` is kept, a 7-digit number is taken as Grenada
  (`1473`), a 10-digit number starting 473 gets `1`; anything else gets no
  WhatsApp button.
- **Start your business** (`/studio/signup`, #2048). Plain frame. `PageHeader`
  "Start your business" with "Free for 30 days. Nothing is public until you
  open your booking page." On laptops the form is on the left (three fifths)
  and a sticky right column holds the preview and the submit card; phones stack
  them in that order. The form has three cards:
  - "Your business": the name, and an optional town.
  - "What kind of business is it?": eleven radio tiles with the home page's
    type icons, two columns on phones and three from `sm`. The chosen tile gets
    a navy border and a 5% navy tint.
  - "Services to start with": the starter lists for that kind, each listing its
    services with length and EC$ price, plus "Start with no services". The first
    list is chosen when the kind changes; "Blank" is never offered.
    The memorable element is "Your booking page", a preview of the public page.
    It shows the typed name in the business-name style, then the kind and town,
    then the chosen services as 56 px rows ("45 min with <owner>", price on the
    right), and "Booking by Barrels". A "Not open yet" note sits beside its
    heading. The submit card holds Turnstile, then a `role="alert"` refusal that
    takes focus, then "Create my business" ("Creating your business…" while
    pending), then the trial line. Success opens the new agenda, where "Complete
    your setup" takes over.
    An empty `/studio` reads "Start taking bookings online" with the same button
    while sign-up is on. While it is off it reads "You are not part of a business
    yet" with "Want online bookings for your business?" (Barrels support's
    address as a link and as text). Both states end with a "Joining a business
    that is already here?" card.
- **Client notes** (#2054). A card titled "Client notes" on the Studio booking
  page, directly under the status notices and above the actions, so an allergy
  is read before the appointment. One plain line says "Only your team sees
  these: formulas, allergies, preferences." The notes are plain text with
  their line breaks kept, then "Updated <date and time> by <name>". Under them, a
  native `<details>` "History (n)" lists every saved version, newest first: the
  time, then "By <name>" ("By a team member" when the account has no name or was deleted, "Joined
  from two customer records" for a merge), then the text or "Notes cleared.", each
  with a thin left rule. With none it reads "No changes saved yet." When there are no
  notes the card reads "No notes about this customer yet." "Add notes" or "Edit notes" (a secondary
  button, every member) opens the card in place: a labelled text box
  ("Notes about <customer>", five rows, a live "n of 2000" count, "Leave it empty
  to remove the notes."), then Save notes (primary) and Cancel. A refusal is a
  focused `role="alert"` line and keeps what was typed; a save says "Notes
  saved." If the notes cannot be read the card says so and offers no editing. Notes merged from two contacts can run past 2000 characters: they read in full, and saving asks to shorten them. An erased customer's card refuses new notes with "This customer's details were erased."
- **Starting prices** (#2054). A service marked "Starting price" in its
  Studio form (one checkbox under the money fields) shows "From EC$250"
  wherever its price appears: the booking page's rows and details, the sticky
  summary, the add-on total, the confirmation and manage pages, the home page
  card tiles, the Studio's agenda, its booking detail, its New booking search and
  its Services list. The word is plain text before the figure, never a badge or
  a colour. A booking keeps the label it was made with. Search engines get a
  minimum price (`priceSpecification.minPrice`), never a price.
- **Install.** A web app manifest (`/studio-manifest.webmanifest`, linked from
  the studio layout) names the app "Barrels Bookings Studio" ("Studio"), opens
  `/studio` standalone, theme `#15006b`, background `#f4f5f8`, with navy
  rounded-square "B" icons in `public/studio-icons/`. No service worker.

## Contrast (WCAG 2.1)

ink/paper 17.74, secondary/paper 7.56, muted/paper 4.83, muted/surface 4.52,
primary/paper 16.88, paper/primary 16.88, negative/paper 5.81, positive/paper
4.81. On the home page ground (`#fbfbfc`): ink 17.2, primary 17.9; muted
is 4.7 there, so muted text never sits directly on the ground (use ink, or a
white card). Small text uses ink, secondary or muted only. `focus` (4.16 on paper) is
for rings and text of 18 px or more. `sky` is decorative and never carries
text on paper.

## States

- **Loading:** a polite `role="status"` line, never a spinner alone.
- **Error:** a short sentence with the next step ("Try a different time"),
  linked to the field with `aria-describedby`. The live region is `role="alert"`.
- **Not open:** the public copy above.
- **Empty studio:** say what to set up first, with a link. Never hide the
  section.

## Type

Inter for everything (`font-sans`, loaded in `src/app/layout.tsx`). Headings use
`font-semibold` or `font-bold`; body is 16 px on public pages so it reads well
on a phone, 14 px is allowed in dense studio tables. `display` is the
business-name heading only.
