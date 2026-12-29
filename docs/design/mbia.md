---
version: alpha
name: MBIA airport website (mbia)
description: The green road sign, the yellow taxi line, asphalt and bright photos of people at the airport.
colors:
  green: "#007a47"
  deep: "#00402a"
  yellow: "#ffc91f"
  yellow-soft: "#ffdb66"
  tar: "#2a2d31"
  parking: "#0b57a4"
  ink: "#10201a"
  muted: "#46564f"
  mist: "#eef5f1"
  rule: "#cfded6"
  paper: "#ffffff"
  dusk: "#24112e"
  status-ontime: "#15803d"
  status-delayed: "#b45309"
  status-cancelled: "#b91c1c"
  board-ontime: "#7fe0ad"
  board-delayed: "#ffd45c"
  board-cancelled: "#ffb0a8"
---

# MBIA airport website

**Status:** Active reference  
**Owner:** Barrels Grenada engineering  
**Last updated:** 2026-12-29

Spec for `apps/web/mbia`, the website for passengers of Maurice Bishop
International (GND) and Herbert A. Blaize Airport, Carriacou (CRU). Source:
`apps/web/mbia/src/app/globals.css`. The Authority as an institution has its own
site and spec: [gaa](./gaa.md). Other lanes: [gms](./gms.md) ·
[gaa-admin](./gaa-admin.md) · [signal](./signal.md).

## The idea

The first page is for somebody who is at the airport or on the way there. It says
what is where, what it costs and how to get help, then leads them along the yellow
line of a taxiway, step by step, to the plane or to the door. Everything is drawn from
what they meet on the way: the road sign, the taxi line, asphalt, the blue parking
sign, the saw-tooth roof of the terminal. Bright photos of people, large fields of
colour, few words. Eugine chose this design on 27 December 2026 and its shorter first
page, with more about the airport, on 29 December.

## Colours

Used as `bg-gaa-*` and `text-gaa-*`; the shared parts of `@barrelsgd/ui` follow
because their names are mapped to these. Light only: pages must print.

| Token | Value | Role |
| --- | --- | --- |
| `--gaa-green` | `#007a47` | Road sign: first screen, page openings, buttons, links in text. White on it 5.4:1. |
| `--gaa-deep` | `#00402a` | Footer, roof, dark field, button hover |
| `--gaa-yellow` | `#ffc91f` | Taxi line, notices, the one strong button on a dark field. Never text on white. |
| `--gaa-yellow-soft` | `#ffdb66` | Hover of a yellow button |
| `--gaa-tar` | `#2a2d31` | Asphalt: the journey and the flight board |
| `--gaa-parking` | `#0b57a4` | Parking only |
| `--gaa-ink` | `#10201a` | Text and headings, dark buttons, sign rules |
| `--gaa-muted` | `#46564f` | Secondary text, outlines of inputs |
| `--gaa-mist` | `#eef5f1` | Behind a form |
| `--gaa-rule` | `#cfded6` | Thin lines in lists, decoration only |
| `--gaa-dusk` | `#24112e` | Over the Carriacou sunset, under white text |
| `--gaa-status-*` | see above | Form messages on white |
| `--gaa-board-*` | see above | Flight status on asphalt; the word always shows |

Put `on-dark` on a green, asphalt or deep green field: the focus ring turns yellow
there.

## Lettering

One family, **Overpass**, drawn after the letters on road signs. 800 for headings
and buttons, 900 for numbers and steps, 700 for links, 400 for text. Text is 17 px.
Sizes are in `@theme`: `text-mega`, `text-hero`, `text-part`, `text-title`,
`text-sign`. Overpass sits high in its line, so a button gets `pt-0.5`.

- Sentence case. No capital-letter labels above headings and no "→" in text.
- At most 70 characters a line.
- Headings of MDX pages start at h2 and skip no level (`src/lib/heading-levels.ts`).
- Times in 24 hours; `.tabular` for flight times.

## Phone, tablet and desktop

| Width | What changes |
| --- | --- |
| Phone, under 768 px | One column. Photo above the sign. Footer links in two columns. Flight status under the flight number. |
| Tablet upright, from 768 px | Sign and photo side by side, steps in five columns, services in four. Lists in two columns. Menu button. |
| Tablet sideways and desktop, from 1024 px | The six main links stand next to the Menu button; related pages beside the text. |

Check 390, 820, 1180 and 1280 px.

## Parts

- **Road sign** (`journey.tsx`, `JourneySign`): two links, `#departures` and
  `#arrivals`; `aria-current` marks the chosen one. The address holds the choice, so
  a link from any page and the Back button work.
- **Taxi line** (`journey.tsx`, `JourneyLine`; `.taxi-line` in `globals.css`): five
  short steps, down the page on a phone, across it from a tablet up. Keep it short: a
  phone shows a whole journey on one screen. A small plane rolls along the line with
  the reader's scrolling. The words are in `src/lib/journeys.ts`.
- **What's at the airport** (`airport-directory.tsx`): one place at a time on a phone,
  chosen with three round photos; all three side by side from a tablet up.
- **Skip the queue** (`premium-services.tsx`), **Good to know** (`good-to-know.tsx`),
  **While you're in Grenada** (`visit-grenada.tsx`): short entries that each open a page.
  Their words are in `src/lib/first-page.ts`. A name on which two content pages
  disagree stays out. A date in Grenada disappears with the first build after it.
- **Drawn places** (`public/images/places/`): plain drawings, so that nobody takes them
  for photos. A real photo with permission replaces them.
- **Flight band** (`flight-band.tsx`): asks for the airline while the site has no live
  times. Movements from the API show under it. No example flights
  anywhere, because people would plan with them.
- **Facts** (`src/app/page.tsx`): parking, money, porters. `first-page-facts.test.ts`
  fails when the page they come from changes.
- **Page opening** (`section-hero.tsx`): title on green over the yellow line, with the
  way back to its section.
- **Directory line** (`page-card.tsx`): thick rule, title, summary, arrow on a green
  square. Not a card.
- **Airport page** (`airport-page.tsx`): sign and photo, facts on yellow, text, links.
- **Flight board** (`flight-board.tsx`): on asphalt, `.tabular` times, status in words,
  only with rows from the API, under the notice for research data. States: empty, rows.
- **Airline links** (`airline-links.tsx`): the flights page when the API has no rows. The
  status page of the airline when it has one, else its website.
- **Menu** (`site-menu-sheet.tsx`): the whole site on one green sign.
- **Footer** (`site-footer.tsx`): the terminal roof, then a person to call.
- **Buttons**: green on white, yellow on a dark field, ink on yellow. Corners 8 px;
  signs 10 to 14 px, tiles 24 to 28 px, photos of places round.

## Do not

- Use the airport codes filled with photos, the round corner or Manrope of the
  [Authority's site](./gaa.md).
- Use `gm-*` tokens or the GMS mark: a different organisation.
- Add shadows, gradients as decoration, or boxes with a thin border around text.
- Show example flights, or a flight time that is not live as live.
- Show an airline's mark until the airline supplies its file.
- Move anything by itself: only a tap or the reader's own scrolling moves things. Smooth scrolling stops with `prefers-reduced-motion`.

## Accessibility

WCAG 2.2 AA: text 4.5:1, targets 44 px, one visible focus ring, no sideways scroll at
320 px. Inputs have a visible label and an outline in `--gaa-muted` (3:1 or more).
Text on a photo stands on a field or on the dusk colour.

## Photos

Every photo comes from the Authority's old website and was already on the live
airport site. `herbert-a-blaize.webp` is `lauriston.jpg` in a smaller format. The Authority
gave permission to release both websites with these photos (owner, 28 December
2026). No photographer's name is on record.
