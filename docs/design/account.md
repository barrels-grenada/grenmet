---
version: alpha
name: Barrels account
description: A person's Barrels account in the Barrels "Plain" skin (owner decision 3 Dec 2026): white ground, near-black ink, Barrels blue for the one primary action, Manrope, the Bands logo. Account-scoped tokens in the app's globals.css.
colors:
  ink: "#111111"
  muted: "#5c5c5c"
  paper: "#ffffff"
  surface: "#f5f5f5"
  rule: "#e3e3e3"
  field-line: "#767676"
  primary: "#0a66ff"
  link: "#0a57d6"
  focus: "#0a66ff"
  positive: "#00843d"
  negative: "#cc0033"
  dark-paper: "#0d0d0f"
  dark-ink: "#ffffff"
  dark-muted: "#c9c9c9"
  dark-surface: "#1a1a1d"
  dark-rule: "#2e2e33"
  dark-primary: "#4d94ff"
  dark-positive: "#3ecf7a"
  dark-negative: "#ff6b81"
typography:
  display:
    fontFamily: Manrope
    fontSize: 24px
    fontWeight: 700
    lineHeight: 1.25
  section-title:
    fontFamily: Manrope
    fontSize: 18px
    fontWeight: 600
    lineHeight: 1.33
  body:
    fontFamily: Manrope
    fontSize: 16px
    fontWeight: 400
    lineHeight: 1.5
  caption:
    fontFamily: Manrope
    fontSize: 13px
    fontWeight: 500
    lineHeight: 1.4
rounded:
  md: 8px
  full: 9999px
spacing:
  unit: 4px
  gutter: 16px
  section-y: 32px
components:
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.paper}"
    rounded: "{rounded.md}"
  avatar-initials:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.full}"
  status-saved:
    textColor: "{colors.positive}"
  status-refused:
    textColor: "{colors.negative}"
---

# Barrels account

The person's own account at `apps/web/account` (`account.barrels.gd`, ADR-0057).
**The Plain skin is applied** (owner decision 3 Dec 2026, #2487): the Google
Account style layout stays, and colour, type and logo come from the Barrels
"Plain" brand (`apps/web/barrels/brand.css`, `docs/design/barrels.md`). It is a
skin only: same pages, layout and components.

Source of truth: `apps/web/account/src/app/globals.css`. It defines
account-scoped `--account-*` tokens (ground, ink, muted, mist, line, field-line,
blue, on-blue, link, positive, negative, warning, on-status, font-sans) and
remaps this app's shadcn semantic layer (`--background`, `--primary`, `--ring`,
`--warning`, …) onto them in `:root` and `.dark`. The shared `@barrelsgd/ui`
globals are unchanged (`--status-warning` stays `#ff9900`), so no other app
moves. `src/app/plain-skin.test.ts` checks the cascade order (the skin `:root`
after every shared `@import`, `.dark` after `:root`), the values and WCAG AA.

**Warning (#2489).** `--account-warning` is `#b36b00` in light (4.18:1 on
`#FFFFFF`, 3.84:1 on mist `#f5f5f5`) and `#ffb020` in dark (10.62:1 on
`#0D0D0F`). Both are amber and clear the 3:1 non-text bar (WCAG 1.4.11). The
password-strength meter (`src/components/password-field.tsx`, `bg-warning` on
step 2 "Fair") and the warning icon tile tone use it. The shared `#ff9900` is
2.14:1 on white and fails, so the account app never uses it for a meter or
indicator.

**Password strength.** The meter is decorative (`aria-hidden`). Its text is the
cue: "Use at least 12 characters." below 12 characters, then "Strength: Weak",
"Fair", "Good" or "Strong", visible and linked to the field with
`aria-describedby`, so colour is never the only cue.
Light and dark; the theme follows the device by default and can be set to Light, Dark or System from the avatar menu or the Appearance page (`/appearance`, #2313, #2476).

Do not use the GMS `--gm-*` palette. A Barrels product must not inherit the
Grenada Meteorological Service brand.

## Principles

- **The person leads.** The page heading is the signed-in name (or the email
  when no name is set), with the email beneath it. Barrels appears as the small
  "Barrels account" label above the heading.
- **One task per block.** The home page is the way in: who am I signed in as,
  what is still missing, and where each thing lives. Nothing is filled in on
  home (#2476): the photo and details are on "Personal info" (`/profile`) and
  the theme is on "Appearance" (`/appearance`).
- **Say what happened.** A refused photo shows the API's reason in words
  ("The photo must be 5 MB or smaller."). Success says who can now see the
  change ("People who share an organisation with you can see it now."). Never
  a bare error code.
- **Colour has jobs.** Blue (`primary`) is the one primary action on a block.
  `positive` and `negative` only sit beside a word, never alone.
- **Phone first.** 375 px is the reference width; targets are 44 px or more.

## Pattern (#2313): Google Account, in Barrels' look

- **Desktop (lg+):** left navigation (Home, Personal info, Security, …), one row per section with a soft-coloured
  circular icon tile (tints of `primary`, `info`, `success`, `warning`,
  `destructive`; no new tokens), the active item a filled `primary` pill,
  Privacy, Terms and Help at the bottom. Home is a centred profile: 112 px
  avatar with an edit-photo badge, name as the large heading, email, a wide
  rounded "Search your Barrels account" box (client-side filter of a static
  index), shortcut chips (Password, Sessions, Two-step sign-in, Bookings,
  Rewards) and a privacy line.
- **Phone:** no sidebar. A profile card, then small group labels over rounded
  card groups (Personal info; Security & sign-in; Bookings & tickets;
  Organisations & roles; Data & privacy). Each row: icon tile, title, one-line
  summary. Unbuilt pages are "Coming soon" rows; "Delete my account" is a card
  of its own. "Appearance" is a row beside "Notification preferences" in Data &
  privacy. Search and Get help are outlined buttons; then the privacy note
  and footer links. Avatar, chips and cards have reserved sizes (no layout shift).
- **Header:** the shared header (`SharedHeader` in `@barrelsgd/ui`, ADR-0087, #3970): the Bands lockup (`BarrelsLockup`, inline SVG named "Barrels"; ink bands and wordmark in `currentColor`, the middle band in `primary`, so one drawing serves light and dark) followed by a muted "account", the shared app launcher, and the avatar
  menu (name, email, Theme, Sign out).
- **Sign out** ends the account session and every browser app opened here.
  "Sign out everywhere" on "Your devices" also ends sessions on other devices.

## Layout (profile blocks)

- One column up to `max-w-3xl`. Header: label, name, email, and a secondary
  "Sign out" button on the right (wraps under the name on phones).
- The profile photo block (on "Personal info"): the avatar on the left at 96 px (stacks above the
  controls on phones), then the file field, Remove, and the status line.
- Spacing follows the shared scale (`spacing.unit` 4 px); blocks are separated
  by `section-y` (32 px).

## Onboarding (#3427)

`/welcome`: one step per page (name, phone, address, date of birth, photo, notification
preferences), each with a purpose line under the title ("what this is used for"), "Profile N%
complete" with a native progress bar (no animation), "Step n of 6", a "Skip this
step" link and a "Skip setup, go to my account" button. Both work without
script. A brand-new account (placeholder name) is sent here once per device from
home; the checklist on home links back with "Set up step by step".

## Finish your profile

A bordered card above the card groups on the home page. It answers one
question: what is still missing from my profile. It shows only while a row is
left to do (#2476): with all four done there is no card (no "4 of 4" list), and
every value can still be changed on "Personal info". A profile that cannot be
read shows no card on home either; a photo that cannot be checked is not counted
as done, so the card stays.

- **Heading and progress:** "Finish your profile" with "2 of 4 done" beneath it
  in `secondary`.
- **Rows** (a list, in this order): Email, Your name, Phone number, Photo. Each
  row has a mark, a title, one line of value or guidance, and one action.
  - The mark is a filled blue circle with a tick when done and an empty ring
    when not. It is decoration; the row title carries "(done)" or "(to do)" for
    screen readers.
  - **Email** is always done and shows the address. It has no action: the
    sign-in address is changed on `auth.barrels.gd`.
  - **Your name** is not done while the first name is blank or is the one a
    quick sign-up made up (the part of the email before the @, with no last
    name); the API decides (`name_is_placeholder`). A one-word name counts:
    only the first name is required. A made-up name is never shown as the
    person's name: the row shows guidance and the page heading shows the email.
    Action: "Add your name", then "Edit name". It opens `/profile/name`.
  - **Phone number** is done when a number is stored and shows it in
    international form. Action: "Add a phone number", then "Change phone
    number". It opens `/profile/phone`. Nothing is said about verification.
  - **Photo** is done when a photo exists. Action: "Add a photo", then "Change
    photo". It opens the photo block of "Personal info" (`/profile#profile-photo`). When the photo could not be checked the row says so and
    is not counted.
- **Actions** are blue underlined links, at least 44 px tall, with the shared
  focus ring. On a phone the action sits under the value; from `sm` it sits on
  the right.
- **Editors** (`/profile/name`, `/profile/phone`): one small form each, at most
  `max-w-sm`, with a primary Save button and a Cancel link back to "Personal info".
  The name form has First name (required) and "Last name (optional)"; a
  made-up name is never offered back, so the fields start empty. The phone form has
  one field with the placeholder "+1 473 440 1234" and the hint "Start with the
  country code. Grenada numbers start with +1 473."; when a number is stored the
  hint adds "Leave this blank to remove your number."
- **Refused field:** the reason sits under its field as `role="alert"` in
  `negative`, the field is marked invalid and what was typed stays. The API
  writes the phone sentence ("Enter the phone number with its country code, for
  example +1 473 440 1234").
- **Failed save:** one sentence under the fields ("Your name could not be
  saved. Try again."), and the failure is reported without the typed value.
- **Saved:** "Personal info" opens with a polite status line above the photo
  block: "Name saved.", "Phone number saved." or "Phone number removed."

## Personal info (`/profile`, #2476)

An inner page (`AccountPage`, left navigation item "Personal info"). First the
profile photo block (`#profile-photo`), then a `SettingsSection` "Details" with
one `SettingsRow` each, in this order: Name ("Edit name" or "Add your name",
`/profile/name`), Email ("Change email", `/security`), Phone number ("Change
phone number" or "Add a phone number", `/profile/phone`), Username and Member
since (no action). Then the staff request, or for staff the GMS Admin note. An
unset value reads "Not set". A read that fails leaves its rows in place with
"Could not be loaded just now." and one alert sentence above the section; the
rest of the page still works. The loading frame draws the same blocks.

## Apps (`/apps`, #2728)

A compact logo grid, like a phone's home screen, in two shelves that always
show: "Your apps" (joined) and "More apps" (everything else). An empty shelf
says so in one line. Each shelf is a list; tiles are 3 across below 360 px, 4
from there and 6 from `md`, with 4 px between them and 20 px between the
shelves, so the page fits one or two screens. Tile heights are fixed per shelf
(132 px in "Your apps", 108 px in "More apps") and the loading frame uses the
same grid and heights.

- **Logo:** 48 px, the shared launcher's colour and icon
  (`@barrelsgd/ui/lib/app-launcher`), so it matches the header launcher and the
  store. The name (two lines at most) and one-line summary come from the shared
  catalogue. An app neither knows gets a neutral `muted` square with its first
  letter and the API's label.
- **Tap:** a joined app whose address is known (this host's environment first,
  then the catalogue) is a link, the whole logo and name, that opens it; a
  three-dot options control sits centred under the name in its own 44 px and
  never overlaps the logo. Any other tile is one link that opens its sheet.
  Each accessible name carries the app name and its state.
- **State in words:** a tile that leads to no Join button says "Waiting" or
  "Admin only" under its name; colour is never the only signal.
- **Sheet:** a native `<dialog>` opened with `showModal()` (the browser keeps
  focus inside, closes on Escape and returns focus to the tile; no dialog
  library is loaded). From the bottom edge on a phone, a centred card from
  `sm`. It holds the logo, name and status word ("Joined", "Waiting for
  approval", "Given by an administrator" or "Not joined"), the summary, what
  joining or leaving means, the joined date, then Open, Join or Leave and a
  Close button. It closes with Close or Escape. "Remove and erase" (#2544) will
  sit under Leave.
- **Without script:** every sheet trigger is a real link to `/apps?app=<key>`;
  that page shows the same details as a panel above the shelves, with a Close
  link back to `/apps`, so Join and Leave never depend on script.

## Appearance (`/appearance`, #2476)

An inner page with the Light / Dark / System segmented control. It is a
preference, so its row sits beside "Notification preferences" in the Data &
privacy cards and it is in search; it is not in the left navigation (the avatar
menu offers the same choice on every page).

## Contrast (WCAG 2.1)

Light: ink/paper 18.88, muted/paper 6.69, muted/surface 6.13, link/paper
6.27, white on blue 4.82, negative/paper 5.81, positive/paper 4.81. Dark:
ink/paper 19.42, muted/paper 11.73, blue/paper 6.47, negative/paper 7.09,
positive/paper 9.63. Non-text (3:1): blue/paper, field-line/paper, and
warning/paper 4.18 (light), warning/mist 3.84 (light), warning/paper 10.62
(dark). Small text uses ink
or muted only. `plain-skin.test.ts` recomputes these.

## States

- **Saving:** a polite `role="status"` line reading "Saving…", and the controls
  are disabled while a request is in flight.
- **Refused or failed:** `role="alert"` with the sentence the API gave, or the
  plain fallback "The photo could not be saved. Try again."
- **No photo:** the initials avatar (first letters of the first two words of
  the name, else the email). The file field reads "Upload photo"; with a photo it
  reads "Replace photo" and "Remove photo" appears.
- **Photo unavailable:** a polite alert says the photo could not be checked and
  the rest of the page still works.

## Type

Manrope (`font-sans`), self-hosted with `next/font/local` from
`src/fonts/manrope-latin-wght.woff2` (OFL licence beside it, copied from
`apps/web/barrels/fonts/`; CSP `font-src 'self'`). Headings use
`font-semibold`; body is 16 px.

## Moved screens (#2272, ADR-0057)

Access, Rewards and Tickets are sections of this app with the same blocks
as Security (Apps moved with them and is now the grid above): `SettingsSection` titles, `SettingsRow` rows, `StatusBadge` words
and one blue primary action at most. Rewards keeps its check-in form first, then
the streak, passport, achievements and cards. A section that cannot be read says
so in one sentence and the rest of the page still works. "Personal info" holds
the Details block and, for a person who is not staff, the Staff tools request.

A new member of staff ends here from the invitation: `/welcome/work` ("Choose a quick
way back in", two choice cards side by side from 768px, "Not now" as a quiet link) and
`/work?new=1` ("You're set", two cards, one main button for the first app, other apps as
rows). Both carry "Step n of 4" above the title (`AccountPage` `step`), as the sign-in
pages before them do.

Organisations (memberships, the invitation page, the organisation rewards admin
and the venue code) use the same blocks. The venue code page keeps its large QR
and code for reading across a counter; the rewards admin keeps one section per
job with its own empty and error state.

"Ask to join" (`/organisations/join`) is where every app sends an account it
refuses: one field (name or code), one sentence on what the administrator will
see, one main button. The answer reads the same whether or not the name was
found. Open requests sit on Organisations: the person's own with Cancel, and for
owners and admins Decline and Accept side by side (full width on a phone, at the
row's end from tablet up; 44 px high wherever the screen is touched).
