---
version: alpha
name: GMS Institutional
description: Calm public-safety authority — navy-anchored, legible first, colour reserved for meaning.
colors:
  primary: "#150578"
  blue: "#2076ff"
  blue-ink: "#1565e6"
  sky: "#33a1fd"
  sky-ink: "#0b6bbd"
  cloud: "#a2d6f9"
  pale: "#f5fafe"
  night: "#0c0344"
  orange: "#fe9920"
  surface-page: "#ffffff"
  surface: "#f5fafe"
  surface-panel: "#ecf6fe"
  surface-secondary: "#ecf6fe"
  surface-muted: "#e6f2fd"
  text-primary: "#111827"
  text-secondary: "#4b5563"
  text-muted: "#5d6472"
  text-inverse: "#ffffff"
  border: "#cfe0f3"
  border-input: "#85888d"
  risk-green: "#00843d"
  risk-yellow: "#ffe923"
  risk-amber: "#ff9900"
  risk-red: "#cc0033"
  risk-grey: "#dcdcdc"
  sky-deep: "#150578"
  sky-mid: "#1565e6"
  sky-light: "#2076ff"
  navy-raised: "#1c0f6e"
  navy-panel: "#27179a"
typography:
  display:
    fontFamily: Noto Sans
    fontSize: 34px
    fontWeight: 700
    lineHeight: 36px
  heading-md:
    fontFamily: Noto Sans
    fontSize: 30px
    fontWeight: 700
    lineHeight: 36px
  heading-base:
    fontFamily: Noto Sans
    fontSize: 26px
    fontWeight: 700
    lineHeight: 32px
  heading-sm:
    fontFamily: Noto Sans
    fontSize: 22px
    fontWeight: 700
    lineHeight: 28px
  nav:
    fontFamily: Noto Sans
    fontSize: 20px
    fontWeight: 600
    lineHeight: 28px
  body-base:
    fontFamily: Noto Sans
    fontSize: 16px
    fontWeight: 400
    lineHeight: 24px
  body:
    fontFamily: Noto Sans
    fontSize: 14px
    fontWeight: 400
    lineHeight: 20px
  body-sm:
    fontFamily: Noto Sans
    fontSize: 13px
    fontWeight: 400
    lineHeight: 20px
  caption:
    fontFamily: Noto Sans
    fontSize: 12px
    fontWeight: 400
    lineHeight: 16px
  label:
    fontFamily: Noto Sans
    fontSize: 11px
    fontWeight: 700
    lineHeight: 16px
  numeral-hero:
    fontFamily: Barlow Condensed
    fontSize: 124px
    fontWeight: 600
    lineHeight: 0.9
  numeral:
    fontFamily: Barlow Condensed
    fontSize: 46px
    fontWeight: 700
    lineHeight: 1
  heading-display:
    fontFamily: Cabin
    fontSize: 36px
    fontWeight: 700
    lineHeight: 1
  data:
    fontFamily: JetBrains Mono
    fontSize: 14px
    fontWeight: 400
    lineHeight: 20px
rounded:
  sm: 4px
  md: 6px
  lg: 8px
  card: 14px
  full: 9999px
spacing:
  unit: 4px
  cell-x: 16px
  cell-y: 12px
  card: 16px
  card-lg: 20px
  section: 32px
  section-lg: 48px
components:
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.text-inverse}"
    rounded: "{rounded.lg}"
  button-brand:
    backgroundColor: "{colors.blue-ink}"
    textColor: "{colors.text-inverse}"
    rounded: "{rounded.md}"
  stat-tile:
    backgroundColor: "{colors.surface-page}"
    textColor: "{colors.primary}"
    rounded: "{rounded.card}"
    padding: "{spacing.card}"
  table-head:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.primary}"
  warning-red:
    backgroundColor: "{colors.risk-red}"
    textColor: "{colors.text-inverse}"
  warning-amber:
    backgroundColor: "{colors.risk-amber}"
    textColor: "{colors.text-primary}"
  warning-yellow:
    backgroundColor: "{colors.risk-yellow}"
    textColor: "{colors.text-primary}"
  warning-green:
    backgroundColor: "{colors.risk-green}"
    textColor: "{colors.text-inverse}"
  link:
    textColor: "{colors.blue-ink}"
  chart-series:
    backgroundColor: "{colors.sky}"
    textColor: "{colors.primary}"
  tag-sky:
    backgroundColor: "{colors.surface-page}"
    textColor: "{colors.sky-ink}"
    rounded: "{rounded.full}"
  focus-ring:
    backgroundColor: "{colors.blue}"
  panel:
    backgroundColor: "{colors.surface-panel}"
    textColor: "{colors.text-secondary}"
    rounded: "{rounded.lg}"
  button-secondary:
    backgroundColor: "{colors.surface-secondary}"
    textColor: "{colors.primary}"
    rounded: "{rounded.md}"
  skeleton:
    backgroundColor: "{colors.surface-muted}"
  metadata:
    backgroundColor: "{colors.surface-page}"
    textColor: "{colors.text-muted}"
  divider:
    backgroundColor: "{colors.border}"
  input:
    backgroundColor: "{colors.surface-page}"
    textColor: "{colors.text-primary}"
    rounded: "{rounded.md}"
  input-outline:
    backgroundColor: "{colors.border-input}"
  warning-expired:
    backgroundColor: "{colors.risk-grey}"
    textColor: "{colors.text-primary}"
  highlight-chip:
    backgroundColor: "{colors.cloud}"
    textColor: "{colors.primary}"
    rounded: "{rounded.full}"
---

# GMS Institutional — DESIGN.md

**Status:** Active reference  
**Owner:** Barrels Grenada engineering  
**Last updated:** 2026-12-11

Agent-readable spec for the GMS institutional lane (`gms`, `docs`, and the public `cap`
alert hub; `gaa-admin` has its own [spec](gaa-admin.md), and `auth` and `events` are
not in this lane),
in the [DESIGN.md format](https://github.com/google-labs-code/design.md): YAML tokens
above, prose rationale below, canonical section order. It restates the contract and
adds **no** tokens. Sources of truth: `packages/gms/src/styles/foundation.css`
(palette), `packages/ui/src/styles/globals.css` (type scale, radius, shadow),
[Design System](../design-system.md) (governance). If this file and a source
disagree, the source wins — fix this file. `scripts/docs/design-md.test.mjs` fails
when a colour here drifts from the CSS.

Other lanes: [gaa-admin](./gaa-admin.md) · [mbia](./mbia.md) · [signal](./signal.md).

## Overview

The Grenada Meteorological Service is the meteorological department of the Grenada
Airports Authority (a client organisation — not a Barrels product). Its public
surfaces are read on phones, under stress, during weather warnings. So: white page,
hairline borders, navy ink, and hue only where it carries brand identity or hazard
meaning. The subject's own vernacular is the official bulletin — issue time,
validity, area, severity — so the characteristic element on any page is a dated,
attributed product, not a decorative hero.

Principles, in priority order:

1. **Legible before beautiful.** AA contrast, 16px body, plain language.
2. **Colour is meaning.** Hazard hues are regulated (CAP risk scale); brand hues never signal danger.
3. **Quiet chrome.** One soft lift for cards, few radii, one primary action per view.
4. **State the facts.** Every product shows who issued it, when, for where, and until when.

**Voice** (Mini Brand Presentation 2026): _clear and accessible_ — plain language
first, technical terms where needed; _credible and informed_ — precise, evidence-based,
never sensational; _calm and reassuring_ — urgency without panic: what is happening,
what it means, what to do next; _helpful and public-focused_ — explain how the
weather affects people's lives, not just the reading.

**Imagery** (same kit): real meteorological subject matter — satellite
imagery, instruments, stations, clouds over Grenada. No generic stock weather or
illustration-kit art.

## Colors

Use the Tailwind alias (`bg-gm-navy`, `text-gm-blue-ink`), never the hex. `primary` in
the YAML is `--gm-navy`; every other key is `--gm-<key>`.

| Name           | Value     | Token                    | Role                                                                                                                    |
| -------------- | --------- | ------------------------ | ----------------------------------------------------------------------------------------------------------------------- |
| Navy | `#150578` | `--gm-navy` | Headings, primary buttons (`--primary`), masthead. 15.85:1 on white. |
| Bright blue | `#2076ff` | `--gm-blue` | Large areas and large white text only (4.1:1). Never small text. |
| Action blue | `#1565e6` | `--gm-blue-ink` | Links, buttons, small blue text, fill behind small white text. 5.2:1. |
| Sky | `#33a1fd` | `--gm-sky` | Fills, chart series, `--accent`. Navy text on top, never white. |
| Sky ink | `#0b6bbd` | `--gm-sky-ink` | Small sky-hued text and icons. 5.45:1. |
| Cloud | `#a2d6f9` | `--gm-cloud`, `--gm-accent` | Soft fills. `--gm-accent` is the highlight on navy and sky grounds (text, icons, focus rings) and a fill with navy text. |
| Pale | `#f5fafe` | `--gm-pale` | Quiet page bands. |
| Night | `#0c0344` | `--gm-night` | Dark page. |
| Orange | `#fe9920` | `--gm-orange`, `--gm-icon-sun` | Logo, weather icons and small signs ([where](#where-the-colours-go-owner-23-dec-2026)). It is almost the amber warning colour, so no orange links or banners. |
| Page           | `#ffffff` | `--gm-surface-page`      | Page background (`bg-background`).                                                                                      |
| Surface        | `#f5fafe` | `--gm-surface`           | Table heads, captions, quiet bands.                                                                                     |
| Card           | `#ffffff` | `--gm-surface-card`     | A card on the page. Dark: `#251a80`, a step lighter than the page (`#0c0344`) and its bands (`#160a5c`), so it shows without relying on its outline.|
| Panel          | `#ecf6fe` | `--gm-surface-panel`     | Grouped panels, compact footers.                                                                                        |
| Secondary      | `#ecf6fe` | `--gm-surface-secondary` | Secondary buttons and chips.                                                                                            |
| Muted          | `#e6f2fd` | `--gm-surface-muted`     | Muted fills, skeletons.                                                                                                 |
| Text primary   | `#111827` | `--gm-text-primary`      | Body text; dark text on light fills. 17.74:1.                                                                           |
| Text secondary | `#4b5563` | `--gm-text-secondary`    | Supporting copy, table cells. 7.07:1 on `surface`.                                                                      |
| Text muted | `#5d6472` | `--gm-text-muted` | Labels, metadata. At least 4.5:1 on every light surface. |
| Border         | `#cfe0f3` | `--gm-border`            | Dividers and container edges. Decorative only (1.47:1).                                                                 |
| Input border   | `#85888d` | `--gm-border-input`      | Outlines of inputs, selects, checkboxes (`--input` in the brand layer). 3.56:1 on white, ≥3.17:1 on every surface tint. |

**Bold sky** (public site `apps/web/gms`, approved 28 Sep 2026). The home hero and
the dark masthead use these; nothing else does.

| Name         | Value                   | Token                                      | Role                                                                 |
| ------------ | ----------------------- | ------------------------------------------ | -------------------------------------------------------------------- |
| Sky deep | `#150578` | `--gm-sky-deep` | Gradient top. 15.85:1 with white. |
| Sky mid | `#1565e6` | `--gm-sky-mid` | Gradient middle. 5.2:1 with white. |
| Sky light | `#2076ff` | `--gm-sky-light` | Gradient bottom. **4.1:1**: large text only. |
| Sky gradient | 170° deep → mid → light | `--gm-gradient-sky` (`bg-gm-gradient-sky`) | Home hero only.                                                      |
| Scrim        | navy at 42%             | `--gm-scrim` (`bg-gm-scrim`)               | Panels behind small text on the gradient (over 8:1 at the light stop). |
| Navy raised  | `#1c0f6e`               | `--gm-navy-raised`                         | Mega-menu panel under the navy masthead.                             |
| Navy panel   | `#27179a`               | `--gm-navy-panel`                          | Featured card inside the navy menu.                                  |

**Dark mode** (public site only, approved 29 Sep 2026). `.gm-site.dark` in
the foundation swaps surfaces (page `#0c0344`, surface `#160a5c`, panel
`#1c0f6e`, muted `#22128f`), text (`#f2f4ff` / `#d3dcfa` / `#a9b4e0`), border
`#3b2ea0`, input border `#7a78c4` and the inks (blue `#8ecbff`, sky `#6fc3ff`).
All text clears AA on every dark surface and the input border clears 3:1
(`apps/web/gms/src/lib/theme-contrast.test.ts` holds every pair, light and
dark). Brand hues, navy fills, the sky gradient and hazard fills do not change;
hazard foregrounds stay dark ink. `.gm-paper` keeps printable products light.
Headings use `text-gm-heading` (navy on light, white on dark), never
`text-gm-navy`, which stays for text on the accent and for fills. The site opens in light
and has a two-state Light / Dark toggle (`ThemeToggle`, `@barrelsgd/theme`); it
does not follow the device and has no Auto choice (owner, 1 Nov 2026, #1001). A
visitor who stored the old Auto choice moves to light.

**Gradient rule:** one gradient per page, only behind the home hero; small text on it
always sits on `bg-gm-scrim`; hazard colours never sit on the gradient (the warning
takeover renders above it on white).

**Hazard colours** follow the CAP risk scale, not the brand. Severity only, and only as
matched pairs:

| Level          | Value     | Utilities (bg / fg)                                   | Text contrast |
| -------------- | --------- | ----------------------------------------------------- | ------------- |
| Green          | `#00843d` | `bg-gm-warning-green-bg` / `text-gm-warning-green-fg` | white 4.81:1  |
| Yellow         | `#ffe923` | `…-yellow-bg` / `…-yellow-fg`                         | dark 14.30:1  |
| Amber (Orange) | `#ff9900` | `…-amber-bg` / `…-amber-fg`                           | dark 8.29:1   |
| Red            | `#cc0033` | `…-red-bg` / `…-red-fg`                               | white 5.81:1  |
| Grey           | `#dcdcdc` | `…-grey-bg` / `…-grey-fg`                             | expired       |

The public shows exactly the issued colour (`@barrelsgd/gms/warning-levels`, owner, 23 Nov 2026): Green (Minor) "Green alert", Yellow (Moderate) "Be aware", Orange (Severe, amber token) "Be prepared", Red (Extreme) "Take action now"; the colour name is always printed beside the words. An ended or replaced warning gets a grey "Ended" strip with its end time and the issued colour as a small tag. An alert with no stated severity is neutral grey with the words "Severity not stated", never a warning colour, and never the red takeover.

Public-guidance aliases: `gm-weather-severity-{low,be-aware,be-prepared,take-action,expired}`.

### Where the colours go (owner, 23 Dec 2026)

Blue carries the site; the sun's orange and the light blues keep it from being one colour.

- **Orange** (`gm-icon-sun`): the short line before a section's small heading, the symbol in a page's
  band, sun and heat signs, the highest temperature's arrow, and on navy the symbols and the one "Get alerts" button (navy words on
  it). It is close to the orange warning level, so it never fills a box of words, never sits on
  the alerts pages, and is never text on a light ground (2.2:1).
- **Signs** (`SignTile`): sun and heat orange, rain and health blue, wind and air pale, sea sky blue,
  everything else navy with an orange symbol.
- Yellow, red, green and grey belong to warnings alone.

## Typography

Noto Sans (`font-sans`; `font-document` for printable output) for all running text
and UI. Headings are Cabin (`h1` to `h4` by default, `font-gm-heading` elsewhere;
printable papers keep their document face). Barlow Condensed (`font-gm-display`)
is for large numerals only. Coded data —
METAR/TAF/SYNOP, station IDs — uses `font-mono` (JetBrains Mono where loaded, else
system mono).

| Role               | Weight                    | Size / line height | Utilities                                                                           |
| ------------------ | ------------------------- | ------------------ | ----------------------------------------------------------------------------------- |
| Display (rare)     | bold                      | 34 / 36            | `text-heading-lg leading-heading-lg`                                                |
| Page title (h1) | Cabin bold, uppercase | 30–36 / 1 | `PageHeader`: `font-gm-heading text-gm-display uppercase tracking-wide` |
| Sub-heading        | bold                      | 26 / 32            | `text-heading-base leading-heading-base`                                            |
| Section title (h2) | Cabin bold | 30 / 36 | `PageSection`: `font-gm-heading text-heading-md leading-heading-md` (sentence case) |
| Card title         | bold                      | 22 / 28            | `text-heading-sm leading-heading-sm`                                                |
| Nav                | semibold                  | 20 / 28            | `text-nav leading-nav`                                                              |
| Body, lead         | regular                   | 16 / 24            | `text-body-base leading-body-base`                                                  |
| Dense body, cells  | regular                   | 14 / 20            | `text-body leading-body`                                                            |
| Small body         | regular                   | 13 / 20            | `text-body-sm leading-body-sm`                                                      |
| Caption            | regular                   | 12 / 16            | `text-caption leading-caption`                                                      |
| Label, table head  | bold                      | 11 / 16            | `text-label leading-label`                                                          |
| Micro              | regular                   | 10 / 16            | `text-micro leading-micro` — metadata only                                          |
| Hero numeral       | condensed 600             | 84–124 / 0.9       | `font-gm-display text-gm-numeral-hero` — current temperature only                   |
| Stat numeral       | condensed bold            | 46 / 1             | `font-gm-display text-gm-numeral`                                                   |
| Heading display | Cabin bold, uppercase | 30–36 / 1 | `font-gm-heading text-gm-display uppercase`: section h2 on the home page |

- Always pair `text-<step>` with `leading-<step>`. Never raw `text-xl`/`text-3xl`.
- Headings bold, UI emphasis semibold, body regular. No light weights.
- Reading measure ≤ 75 characters: `max-w-prose` or `max-w-3xl` for running text.
- Numbers that are compared (temperatures, times, tables) use `tabular-nums`.
- Default tracking. `tracking-wide` only on short uppercase labels; avoid ALL-CAPS for anything longer than a label.

## Layout

- **Spacing:** Tailwind's scale on a 4px unit. Never define `--spacing-*` (it shadows
  Tailwind's computed scale — see [Design System](../design-system.md#how-the-design-system-works)).
- **Rhythm:** card padding `p-4 lg:p-5`; cell padding `px-4 py-3 lg:px-6`;
  section gap `mb-8 lg:mb-12`; tile grid `gap-3`; stacked prose `space-y-6`.
- **Parts, not copies:** the page column is `ui-column`, a card is `ui-card`, a quiet
  tinted box is `ui-note`, the small line of
  capitals is `ui-kicker` (`packages/ui/src/styles/layout.css`); the coloured sign beside a name is
  `SignTile`. Name the part and add only what is the page's own. `src/lib/parts.test.ts` refuses a
  page that writes one out by hand.
- **Width:** page `ui-column`; reading `max-w-3xl` / `max-w-prose`.
- **Header:** `h-header` (72px), sticky, `border-b border-gm-border`.
- **Screen sizes, space and columns:** [the shared rules](../design-system.md#layout-every-app).
  Here `xs` gives two small cards across, `phone` the full-size logo, `sm` the desktop's columns
  with a phone's spacing, `lg` the open menu bar and rows of four. A height that matters uses `dvh`.
- **Mobile first:** design at 375px, then `sm`/`lg`. Touch targets ≥44px on mobile
  (the header CTA is `h-11`).
- **Page skeleton:** breadcrumbs (automatic, from the pages layout) → `PageHeader` →
  one or more `PageSection` → optional link list. Use these instead of hand-rolled
  `h1`/`h2`. New pages get breadcrumbs by being in `NAV_SECTIONS` (or under a page that is).

## Elevation & Depth

A card is the same thing in light and dark (owner, 23 Dec 2026): its own fill, a hairline
border and one soft lift. Never rely on the outline alone.

1. Page and bands — white and `--gm-pale`; dark `#0c0344` and `#160a5c`.
2. Card — `bg-gm-surface-card shadow-card border border-gm-border`: white with a soft navy
   shadow; dark, a step lighter than the page with a deeper shadow.
3. Inside a card — a tint (`bg-gm-surface`, `--gm-surface-panel`), never a second lifted card.
4. Overlay — dialogs, sheets, menus: the primitive's own shadow.

Focus is always visible: `focus-visible:ring-*`, or `shadow-gm-focus` on custom controls.

## Shapes

Five radii only; nest concentrically (child radius ≤ parent).

| Element                                                                                  | Utility           | Value  |
| ---------------------------------------------------------------------------------------- | ----------------- | ------ |
| Swatches, small chips                                                                    | `rounded`         | 4px    |
| Buttons, inputs, nav CTAs                                                                | `rounded-md`      | 6px    |
| Icon tiles, thumbnails                                                                   | `rounded-lg`      | 8px    |
| Every card and bordered container: tiles, tables, link cards, FAQs, notices, alert cards | `rounded-gm-card` | 14px   |
| Pills, avatars, status dots                                                              | `rounded-full`    | 9999px |

## Components

Each: **Role** · **Specs** · **Context**.

- **Button** (`@barrelsgd/ui/components/ui/button`) · Primary action · `default` = navy fill, white text, `font-medium`, `rounded-lg`; header CTA `h-11 rounded-md px-4 font-semibold text-body-base` · One primary per view; others `outline`/`secondary`. Loading keeps the label and adds a spinner.
- **Stat tile** (`apps/web/gms/src/components/pages/stat-tiles.tsx`) · Headline figures · `rounded-gm-card border border-gm-border bg-background p-4 lg:p-5`; muted uppercase tracked `text-label` label, navy condensed bold `text-heading-lg` figure · 1/2/4-col grid, `gap-3`.
- **Info table** (`…/pages/info-table.tsx`) · Reference data · `rounded-gm-card border`; head `bg-gm-surface` navy bold uppercase tracked `text-label`; cells `text-body` secondary; `monoColumns` for coded data · Wrapped in a focusable, labelled `section` that scrolls sideways, so keyboard users can reach and scroll it (owner, 13 Nov 2026); always has a caption, which also names the region.
- **Page header / section** (`page-header.tsx`, `pages/page-section.tsx`) · Titles · h1 navy Cabin uppercase `text-gm-display`, subtitle secondary `text-body-base`; h2 navy Cabin `text-heading-md`, `mb-3 lg:mb-4` · Every page.
- **Issued product** (`/weather/issued/[id]`) · One title, Grenada issue and validity times, then the PDF and feed links. Morning, midday and evening forecasts lead with the forecaster’s words and facts. Dated days use `InfoTable`, one card per day on phones. Keep the issued wording, units and precision. Separate alerts at issue time from the link to current alerts. The heading of the forecast names the day of issue. The time of publication and the revision stay in view; “Full forecast paper” opens the paper. An alert snapshot that cannot be read says so, and each alert names its colour level in words. Other products show the paper in full.
- **Link list** (`…/pages/link-list.tsx`) · Onward links · 2-col grid of `rounded-gm-card` bordered cards, blue-ink arrow, border turns blue-ink on hover.
- **Alert status line** (`alertsSummary` in `apps/web/gms/src/lib/cap-alerts.ts`, re-exported from `cap.ts`) · The live warning state · exactly one wording everywhere: "No active alerts", "<level> · <n> active" (e.g. "Be prepared · 1 active", level from the most severe alert), or "Alerts unavailable"; under "No active alerts" the guidance line and the legend's green row read "Nothing in effect. Plan as normal."; when nothing at all is in effect `/alerts` lists both checks once ("Warnings and watches: none in effect", "Green alerts: none in effect") instead of two empty sections (owner, 13 Nov 2026); surface coloured by `WARNING_LEVEL_SURFACE` · Header pill (icon and colour on phones, words from the width where the bar has room; owner, 10 Nov 2026; more than 22 characters stand on two lines, at the same size), mobile menu top row, mobile accordion title, desktop panel header, Alerts menu card — all link to `/alerts`.
- **Alert card** (`@barrelsgd/gms/components/alert-card`) · A CAP warning · severity strip `gm-warning-*-bg/-fg`, `rounded-t-lg`, `font-document`; strip title states severity in words · The only place hazard colours are large fills.
- **Sky hero** (`apps/web/gms/src/components/home/sky-hero.tsx`, table layout approved 9 Oct 2026) · The latest reading and the five-day forecast as one set of tabs · the brand line "Your spice weather" (heading face, uppercase), then a Now tab and five day tabs, and the selected tab's panel under them; Now is selected on `/`, a dated route selects its day (`/weather` selects today) · Phones: a picture card for the selected tab (Now: pin, observed time · station, hero numeral, weather, feels like; a day: date · Forecast, maximum, sky in words, minimum; both with a small sky scene, same height), then a six-column strip whose first column is Now · Tablet and desktop: the Now card is the first tab beside the five day tabs · Day tabs: day, date, coloured sky icon (rain sky, sun orange; from the forecaster's Conditions choice, rain words win; a chosen Clear or Fair is the sun, tonight the moon of the "Tonight" tile with the word "Clear" or "Fair"; "clear" in the text alone names no sky; no known sky, no icon and no word), maximum and minimum; after the evening forecast today's tab reads "Tonight" with its low on top, and the Now card links "Tonight: …, low …"; chance of rain is in the day panel, not the row (owner, 10 Nov 2026); each links to its dated route · Panels use one reading grid: icon, bold value, optional small qualifier, label; two columns on phones, four on tablets, auto-fill on desktop; air quality spans the row on phones · Now panel: wind, gusts, humidity, dew point, pressure (trend as an arrow), visibility, cloud cover, UV, rain, air quality · Day panel: maximum and minimum (in the picture card on phones), Forecast chip, date, the forecaster's words, then wind, gusts, chance of rain, rainfall, humidity, cloud cover, seas (sea state as qualifier), swell, sunrise, sunset, high tides, low tides, visibility, air quality; forecasts carry no feels like or UV · One Metric / Imperial switch sets every unit, sits in the first hero card and is remembered (owner, 1 Nov 2026): metric shows °C, km/h and mm, imperial °F, mph and inches; the API keeps WMO units (knots, see the units section of `docs/web/gms-reference.md`). No shortcut buttons under the hero. No provenance chips (owner decision); a reading older than two hours says "Last observed 13:00". Today's card says when its forecast was issued, on the scrim when that was another day. Level tags are neutral, never hazard colours. Warnings never sit in the hero.
- **Location switcher** (`apps/web/gms/src/components/home/location-switcher.tsx`) · Choose a place on the sky hero · pill links on `bg-gm-scrim`, current place white with navy text and a pin · Enabled places: MBIA and Carriacou (owner, 1 Nov 2026). Renders only when two or more places are enabled; a place without its own station data shows the national forecast, labelled, never another station's reading.
- **Three layouts, one page** (owner, 23 Dec 2026; built mobile first) · Phone below 640 px: one column, small cards two across · Tablet 640 to 1023 px: the desktop's columns with the phone's tight spacing and touch (card rows swipe) · Desktop from 1024 px, a tablet on its side included: three or four columns, roomier. Spacing changes in the shared parts (`HomeSection`, `PageHeader`, `PageSection`, `InfoTable`, `LinkList`), never page by page · The hero with the menu bar fits a 390 by 745 px phone screen on Now · touch targets stay 44 px · motion is a fade or a press answer of 200 ms or less, and none under reduced motion.
- **What the home page shows of the CMS** (owner, 23 Dec 2026): the home page is a summary, the archive pages hold everything. From the Desk: the official cards, then posts up to four (three pinned at most). Live from GMS: three, and a post without an end time leaves after three days. Weather news: one large and up to six small. Questions: five, three on phones. Discover: four or two, never an odd number; two weather words from the glossary fill an empty place. The limits sit in the site, not in the CMS, so editors can publish as much as they like.
- **Home page order** (`apps/web/gms/src/components/home/home-sections.tsx`; homepage v2, owner 1 Nov 2026) · Alerts (only when something is in force or the feed is down) → sky hero → Weather now → From the Desk (with the official products) → Grenada in data → Weather news → Discover → questions → footer · Section backgrounds alternate white and surface. The weather site has no public sign-in (removal of the hidden button: #1006). Discover's "Tonight" tile shows "Moon and tides coming soon" with the sun times, never a calculated moon phase, until the almanac database holds the moon figures (owner, 5 Nov 2026); the tile stays, so the section is never empty.
- **Sun and moon** (`/weather/sun-and-sky`) · Show sunrise, sunset and day length for seven days starting today in Grenada. Credit the Point Salines calculation below the table. Only moon phases carry a compact notice.
- **From the Desk feed** (`ForecastDesk` in `…/home/live-sections.tsx`, rules in `apps/web/gms/src/lib/desk-feed.ts`) · The forecasters' words and the official products as one row (phones swipe sideways with the next card peeking; portrait tablets show two cards (owner, 13 Nov 2026: three left a headline too little room) and wider screens four, in a grid with no arrows; owner, 9 Nov 2026) · Order: the pinned official briefing (Public Weather Forecast) first, then official product cards in that order (Marine Forecast, Tropical Weather Outlook, Climate Bulletin, issued on the 15th of each month; owner, 5 Nov 2026), the daily "Plan your week" sector card (compact, shaped like a desk post, with one row of six sector icons and a link to the full `/plan-your-week` page; owner, 8 Nov 2026), then desk posts newest first · Card: initials avatar, display name and role (never a username; "Grenada Meteorological Service" when the author has no name to show), time; type label (navy for official, tint for desk); the first line as a bold headline, the rest as body; a picture below the text with its credit line, which always shows ("Photo: GMS" when the picture has no credit; a stock fallback on a story without a picture reads "Photo: Unsplash", owner to confirm); official cards take the picture of the newest pinned desk post based on that product, else the CMS "Card pictures" picture for their kind, else their type's credited standard photo from `apps/web/gms/src/lib/stock-pictures.ts`, and the sector card shows the CMS "Plan your week" picture, else its Grenada photo (owner, 10 Nov 2026; card pictures: #1149); every desk card has the same light border, and only the navy label marks what is official; then the type's extras (issued and valid times with Read and PDF, sector list, chart, audio bar, video still with captions). Official cards carry no emoji; desk posts may · The Marine Forecast is a forecast like Morning, Midday and Evening (05:00, valid 05:00 to 05:00, alerts and warnings in force imported, mph and feet) with its own PDF sheet · An expired briefing stays, marked "Expired <time> · next forecast due <time>" (Grenada time, the homepage clock) · During an amber or red warning official cards lead and desk posts follow; under red, desk posts older than the warning's issue time (the CAP warning's sent time) sit behind "Earlier posts" and newer posts stay in the row; if that time cannot be read, every desk post sits behind it · Audio and video are YouTube or Facebook embeds (SoundCloud for audio), click-to-load: the card shows a play button, and the provider's frame loads only when the reader presses it.
- **Weather now panel** (`apps/web/gms/src/components/home/weather-now-panel.tsx`) · Satellite, Wind, Seas, Audio and Video as tabs on one 16:9 stage, so a tab change never resizes the panel · Opens on the first tab with something to show (Audio, then Video; Satellite when neither is posted; owner, 13 Nov 2026) · A picture tab whose feed has never sent anything says that it is still to come; a list that cannot be read, or a picture too old to show, says it is not available right now · Opening on a media tab shows a play button; the provider's frame loads only after the reader chooses a tab, an item or Play.
- **Grenada in data** (`GrenadaInData` in `…/home/data-sections.tsx`, figures from `lib/month-summary.ts`) · Four cards, one per parameter: Rainfall (total, heavy rain days), Temperature (hottest day, coolest night), Wind (average with direction, strongest gust), Dry spells (longest, current) · Each figure has one line comparing it with the 1991–2020 normal · Month so far at MBIA; until the 5th it shows the previous month, final · Computed from eRegister statistics, never typed · A figure not reported yet shows its label and "Not reported yet", with no dash (owner, 13 Nov 2026) · Dry spells give way to one sentence with the number of days reported when a finished month lacks more than three rain days, or the running month more than one · Two cards per row on phones and tablets, four on desktop.
- **Footer** (`apps/web/gms/src/components/footer.tsx`) · Top: "Get official alerts first" (app, WhatsApp, email, alerts feed) beside "In an emergency" (911, NaDMA, local radio); then the full logo, published contacts, social links and link columns; then the legal row · No staff sign-in link.
- **Site search** (`…/site-search.tsx`) · Find any page or article · masthead button and `/`; `CommandDialog` with local ranking · Finished pages only.
- **Breadcrumbs** (`apps/web/gms/src/components/site-breadcrumbs.tsx`) · Where am I · Home › section (sitemap anchor or section page) › URL ancestors; current page omitted (the `h1` names it); `text-body-sm` secondary, blue-ink hover · Automatic on every standing page; logic in `src/lib/breadcrumbs.ts`.
- **Logo** (`@barrelsgd/gms/components/logo`) · Brand mark · variants `primary | submark | wordmark | monogram | icon`, all raster from the official files (`monogram` shows the full lockup until there is a short version). The weather header shows the `icon` below the medium width and the lockup from it; size via `className` only (`h-9 w-auto` header, `size-7` icon); dark mode handled automatically. Placement: the `monogram` (the kit's secondary "GMS" logo, the owner's preferred mark) in headers and other tight bars; the `primary` lockup where the full name earns its space (footer, official documents); `icon` below ~32px; `submark` (badge) only at 180px and above.
- **Badge / Alert / Dialog / Tabs** (`@barrelsgd/ui`) · Already branded by the GMS brand layer — don't restyle per app.

### States every surface must design

Empty ("No warnings in force" is a _good_ state — say so plainly; owner rule:
never auto-hide an empty section, show its empty state so it can be reviewed;
editors hide sections through the CMS), loading (skeleton
matching final layout, no shift), error (what failed + what to do), stale ("Latest
observation 06:00 — older than usual"), and long content (wrapping station names,
multi-day validity).

On `/weather/issued` and `/alerts/bulletins`, show current products first. Name
all empty categories once, under "No current issue" or, for the green alerts,
"No green alert in effect for" with a link to the warnings. Never "None in
effect": during a warning that reads as an all-clear.
An unreadable feed gets only an error message. On `/climate/historical`, if a
group has no monthly or annual figures, show one sentence in place of its
table. Keep the list of periods with too few days reported.

## Do's and Don'ts

**Do**

- Use the `-ink` variant for text under 24px regular / 18.66px bold and icons under ~24px.
- Colour headings with `text-gm-heading`; keep `text-gm-navy` for text on the accent or other fixed light fills.
- Check both themes: an ink used as a fill behind white text lightens in dark mode, so give it `dark:text-gm-navy`.
- Put small white text on `bg-gm-blue-ink`, never on `bg-gm-blue`.
- State severity in words _and_ colour ("Amber warning — be prepared").
- Show issue time, validity, and area on every product.
- Use `PageHeader`/`PageSection` and the named type scale.
- Set coded weather data in `font-mono`, compared numbers in `tabular-nums`.
- Keep printable documents ("papers") light in dark mode.
- Use emoji only inside the text of From the Desk posts and stories; warnings, official products, the hero and data stay emoji-free (never as icons, see Don't).
- Credit every photo and image ("Photo: name, licence").

**Don't**

- Hardcode a hex, `px` size or radius, or add values to Tailwind config.
- Put `gm-accent` or cloud text on a light ground, sky as small text (2.7:1), or white text on sky.
- Use `gm-orange` for a banner, a box of words or text on a light ground.
- Use a hazard colour for decoration, or a brand hue to signal danger.
- Give a card any shadow but `shadow-card`, lift a card inside a card, or use radii beyond the five above.
- Set `width`/`height` on the logo or hardcode an asset path.
- Use a gradient anywhere but the home hero, or put small text on it without `bg-gm-scrim`.
- Reach for generic "AI" styling: gradient-filled text, glassmorphism, emoji icons, card-kit grids with no hierarchy.
- Add or change a `--gm-*` token without approval.

## The menu (owner, 23 Dec 2026)

- Phone and tablet: navy shortcuts on top, then a white list of sections with thin lines; the section you are in has a navy symbol. Section names use the heading face at `text-nav`, the small line under them the text face. One block at the foot holds the social accounts and the two actions. The rows grow with the screen, so no phone shows an empty gap.
- Menu links to today, the next days and current conditions open the home page on that tab.

## Navigation labels (issue #1168)

- A page whose product GMS does not issue yet keeps its address and its placeholder notice (the notice alone, never an empty picture frame, table or tile beside it). No menu, section page, footer, sitemap or search result lists it, and the site never announces what is coming (owner, 23 Dec 2026). `isComing` in `packages/gms/src/nav-sections.ts` marks it.
- The `planned` flag is for pages not built at all: it routes to the placeholder page and must never sit on a link whose page exists.
- Green-level products are **GMS alerts**; yellow, orange and red notices are **warnings**. Every hazard page shows both.

## Accessibility & interaction

Target WCAG 2.2 AA. Adapted from the GOV.UK Design System and Vercel's Web Interface
Guidelines to this lane:

- **Semantics first:** real `<a>`/`<Link>` for navigation, `<button>` for actions, one `h1`, no skipped heading levels; the root layout renders `SkipLink` (`@barrelsgd/ui/components/ui/skip-link`) targeting `<main id="main-content">`.
- **Keyboard:** everything operable by keyboard; visible `:focus-visible` ring; focus moves into and returns from dialogs.
- **Targets:** ≥24px everywhere, ≥44px for primary touch targets.
- **Non-text contrast:** controls whose boundary identifies them (inputs, checkboxes) need ≥3:1. `--input` resolves to `--gm-border-input` (3.56:1) in every GMS brand layer — never draw a control's outline with `--gm-border`.
- **Colour is never the only signal:** pair with text or an icon (see Warning Pattern Checklist in `docs/design-system.md`).
- **Motion:** only to show cause and effect; honour `prefers-reduced-motion` (CSS only: `motion-safe:`/`motion-reduce:` or a media query; the app loads no animation library); animate `opacity`/`transform` only; never `transition-all`. Use the two shared curves in `globals.css`: `ease-ui-out` for what appears or answers a tap, `ease-ui-move` for what travels. A control takes `ui-press`; a small text link takes `ui-tap` (a finger-sized area). The marked tab slides to the chosen one; the sky picture arrives once with its panel; the menu comes down and its rows follow. Nothing repeats, figures never move on their own, and a card at the edge of a row changes size only, never opacity (faded small print fails contrast).
- **Forms:** visible labels, errors beside the field, focus the first error on submit, correct `type`/`inputmode`/`autocomplete`, never block paste, 16px inputs on mobile.
- **Content:** plain language, sentence case, active voice, numerals for counts, `…` not `...`, times with a zone ("06:00 AST"), locale-aware dates.

## Agent prompt guide

Quick reference: navy `gm-navy` ink/primary · blue ink `gm-blue-ink` links · sky
`gm-sky` accent fill · `gm-accent` on navy · borders `gm-border` · body
`gm-text-primary`/`gm-text-secondary` · white page · Noto Sans, Cabin headings (Barlow Condensed for big numerals) · sky gradient on the home hero only · 5 radii.

Before coding, write a two-line plan — the page's single most important element, and its one primary action — then check it against _Overview_ principles.

1. "Build a stat-tile row for today's rainfall, wind and pressure per `docs/design/gms.md`: bordered `rounded` tiles, muted label, navy bold value, `tabular-nums`, 4 columns on `lg`."
2. "Add a station observations table with `InfoTable`; METAR in `monoColumns`; caption states the observation time; no custom colours."
3. "Create a warnings section with `AlertCard` per active warning, plus an explicit empty state 'No warnings in force' when there are none."
4. "Design a navy hero band with a `gm-accent` chip and white `text-heading-lg` heading. No blue text on navy; one CTA."
5. "Add a secondary action beside the primary Button: `outline` variant, `rounded-md`, no new colours."
