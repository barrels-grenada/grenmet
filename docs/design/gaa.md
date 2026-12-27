---
version: alpha
name: GAA corporate
description: The Grenada Airports Authority as an institution. Giant airport codes filled with photos, flat fields of navy, blue, sky and gold.
colors:
  navy-ink: "#071240"
  blue: "#1450b8"
  gold: "#f7bd36"
  green: "#007a47"
  navy: "#0b1534"
  link: "#1450b8"
  ink: "#0b1534"
  muted: "#4c5a78"
  sky: "#d5e6f8"
  rule: "#c3d3e6"
  paper: "#ffffff"
  dark-navy: "#eef3ff"
  dark-link: "#93bdf7"
  dark-ink: "#e6ebf7"
  dark-muted: "#b4c0da"
  dark-sky: "#1b2c55"
  dark-rule: "#34456f"
  dark-paper: "#0b1228"
---

# GAA corporate site

**Status:** Active reference  
**Owner:** Barrels Grenada engineering  
**Last updated:** 2026-12-27

Spec for `apps/web/gaa`. The public airport website is a separate site with its
own spec: [mbia](./mbia.md). Source: `apps/web/gaa/src/app/globals.css`.

## Who it is for

Journalists, bidders, job seekers, partners and government readers, often on a
phone. They want a fact, a date, a document or a phone number. Passengers land
here by mistake, so every page offers the airport website: in the header, the
phone menu, the footer and a green door on the home page.

## What belongs on which site

| Subject | Lives in | Not in |
| --- | --- | --- |
| Who the Authority is, its board and management, projects, careers, tenders and corporate news | this site | the airport website, once the redirects are on |
| Flights, travel, parking, shops, lost property, request forms, accessibility at the airport, drone and filming rules, airport histories | `apps/web/mbia` | this site, which links there |
| Fees, cargo, advertising and other services for businesses | `apps/web/mbia` (`/business`) | this site |
| Weather, warnings and marine forecasts | `apps/web/gms`, `apps/web/cap` | this site |
| Staff tools | GMS Admin and Ops | any public site |
| Articles and photos that editors write | `apps/web/cms` (`cms.barrels.gd`), the one CMS for every site | a second editor or database here |

The first release has no CMS: its text is MDX in this app, and only news needs
an editor. When news comes from the CMS, the build reads it and the site stays
static. The CMS then has to say which site an article is for, or a weather story
could appear here. It does not do that yet.

### Old pages of the airport website

These become permanent redirects in one change to `apps/web/mbia`, once this
site is live. Until then both
copies exist, and only the mbia copy is public.

| mbia.barrels.gd | This site |
| --- | --- |
| `/corporate`, `/corporate/about-gaa`, `/corporate/company-profile` | `/about` |
| `/corporate/community-engagement` | `/about#community` |
| `/corporate/sustainability-community` | `/about#environment` |
| `/corporate/our-partners` | `/about#partners` |
| `/corporate/leadership-governance`, `/corporate/board-of-directors` | `/leadership` |
| `/corporate/careers-opportunities` | `/careers`, only with `GAA_SHOW_CAREERS` |
| `/development` | `/projects` |
| `/development/recently-completed-projects` | `/projects/runway-and-road-upgrade` |
| `/development/ongoing-upcoming-projects`, `/development/herbert-a-blaize-airport-development` | `/projects/herbert-a-blaize-airport-development` |
| `/development/future-plans` | `/projects/30-year-master-plan` |
| `/news` | `/news`, only with `GAA_SHOW_NEWS` |

The two articles on mbia have no copy here: one is older than its date says and
the other makes undated claims.

## The idea

Three airport codes, as large as the screen allows. The chosen one is filled with
a photo of its airport. Around them: large flat fields of navy, blue, sky and
gold, very large lettering and few words. Eugine chose this design on
27 December 2026.

## Colours

Light is the default; dark is the reader's own choice (button in the header) and
is kept on the device. The first four are fields that stay the same in both.

| Token | Light | Dark | Role |
| --- | --- | --- | --- |
| `--gaa-navy-ink` | `#071240` | same | Header, first screen, footer, text on gold |
| `--gaa-blue` | `#1450b8` | same | Page opening, finished projects, the menu |
| `--gaa-gold` | `#f7bd36` | same | Long-term plans; hover and focus on navy and blue |
| `--gaa-green` | `#007a47` | same | The one door to the airport website, in that site's own green |
| `--gaa-navy` | `#0b1534` | `#eef3ff` | Headings, primary button |
| `--gaa-link` | `#1450b8` | `#93bdf7` | Links in text, airport codes on paper, focus ring |
| `--gaa-ink` | `#0b1534` | `#e6ebf7` | Body text |
| `--gaa-muted` | `#4c5a78` | `#b4c0da` | Secondary text |
| `--gaa-sky` | `#d5e6f8` | `#1b2c55` | Dated plans, the Authority, empty states |
| `--gaa-rule` | `#c3d3e6` | `#34456f` | Lines between list rows |
| `--gaa-paper` | `#ffffff` | `#0b1228` | Page |

`src/app/theme-contrast.test.ts` checks every text pair at 4.5:1 in both themes.
Put `on-dark` on a navy, blue or green field: the focus ring turns gold there.

## Type

Manrope at 800 (`font-display font-extrabold`) for headings, set tight; Inter for
text. Sizes are in `@theme`: `text-code` (airport codes), `text-giant` (the sign
of a project), `text-title` (page title), `text-head` (section title). Text at
most 70 characters a line. Sentence case; no capital-letter labels above
headings.

## Phone, tablet and desktop

| Width | What changes |
| --- | --- |
| Phone, under 768 px | One column. The open code shows its photo and facts right under it. |
| Tablet upright, from 768 px | Two columns: codes left and photo right, sign left and project right, three doors in a row. Menu button. |
| Tablet sideways and desktop, from 1024 px | The row of links replaces the Menu button (from 1280 px when more than six sections are on); more room around everything. |

Check 390, 820, 1180 and 1280 px, light and dark.

## Parts

- **Airport codes** (`airport-codes.tsx`): one button for each airport; the photo
  comes from `content/airports/`, with `focus` for the part that stays in view.
  In forced colours the letters show without the photo.
- **Project panels** (`project-panels.tsx`): the `panel` in a project's front
  matter. The field says what the words say: blue is finished, sky is a dated
  plan, gold is long-term.
- **Page opening** (`page-header.tsx`): title and lead on blue with one large round
  corner, the same corner as the photos.
- **Split section** (`split-section.tsx`): heading left, content right.
- **Lists** (news, notices, positions): rows with a line between them, not cards.
- **Project status** (`project-status.tsx`): "Completed in 2025", "Planned in 2025"
  or "Long-term plan". Never "under way": the site cannot know what happened since.
- **People** (leadership): only a list the Authority confirmed, with its "As of"
  date. Without one the page shows the tasks of each body and no gap.
- **Notice** (`notice-list.tsx`): opening and closing dates always; the word
  Open or Closed only in the browser, because the page is built once.

## Do not

- Use the road sign, the taxi line or the lettering of mbia: the two sites are
  related, not the same.
- Put text on a photo without a field behind it.
- Show a figure, name, tender or position that GAA has not given.
- Use `gm-*` tokens or the GMS mark.

## Draft notice

A Cloudflare Pages build of any branch but `main` shows one line above the header,
"Draft of the new website, for review only" (`draft-notice.tsx`). The live site never
shows it. It goes by `CF_PAGES_BRANCH`, so there is nothing to switch.
