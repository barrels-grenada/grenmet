---
version: alpha
name: GAA corporate
description: The Grenada Airports Authority as an institution. Same brand as the airport website, quieter.
colors:
  navy: "#0a1e5e"
  navy-ink: "#071240"
  sea: "#0e7fa8"
  gold: "#f0b429"
  ink: "#101828"
  muted: "#52627d"
  mist: "#f4f7fb"
  rule: "#e2e9f3"
  paper: "#ffffff"
  dark-navy: "#dbe4ff"
  dark-sea: "#6bb8e4"
  dark-ink: "#e6ebf7"
  dark-muted: "#a7b3cb"
  dark-mist: "#121c38"
  dark-rule: "#2a3758"
  dark-paper: "#0b1228"
---

# GAA corporate site

**Status:** Active reference  
**Owner:** Barrels Grenada engineering  
**Last updated:** 2026-12-23

Spec for `apps/web/gaa`. The public airport website is a separate site with its
own spec: [mbia](./mbia.md). Source: `apps/web/gaa/src/app/globals.css`.

## Who it is for

Journalists, bidders, job seekers, partners and government readers, often on a
phone. They want a fact, a date, a document or a phone number. Passengers land
here by mistake, so every page offers the airport website: in the header, the
phone menu, the footer and a band on the home page.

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

These become permanent redirects in one change to `apps/web/mbia`, after the
Authority has approved the text here and this site is live. Until then both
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
| `/development/ongoing-upcoming-projects`, `/development/lauriston-airport-development` | `/projects/herbert-a-blaize-airport-development` |
| `/development/future-plans` | `/projects/30-year-master-plan` |
| `/news` | `/news`, only with `GAA_SHOW_NEWS` |

The two articles on mbia have no copy here: one is older than its date says and
the other makes undated claims.

## Colours

The `--gaa-*` names and light values are those of mbia. Light is the default;
dark is the reader's own choice (button in the header) and is kept on the device.

| Token | Light | Dark | Role |
| --- | --- | --- | --- |
| `--gaa-navy` | `#0a1e5e` | `#dbe4ff` | Headings, primary button, links on mist |
| `--gaa-navy-ink` | `#071240` | same | Footer, passenger band, airport signs |
| `--gaa-sea` | `#0e7fa8` | `#6bb8e4` | Links in running text on paper, focus ring |
| `--gaa-gold` | `#f0b429` | same | On navy ink only: signs, the passenger button, the footer edge |
| `--gaa-ink` | `#101828` | `#e6ebf7` | Body text |
| `--gaa-muted` | `#52627d` | `#a7b3cb` | Secondary text |
| `--gaa-mist` | `#f4f7fb` | `#121c38` | Title band, empty states |
| `--gaa-rule` | `#e2e9f3` | `#2a3758` | Lines between list rows |
| `--gaa-paper` | `#ffffff` | `#0b1228` | Page |

`src/app/theme-contrast.test.ts` checks every text pair at 4.5:1 in both themes.
Sea on mist fails in light: use navy there.

## Type

Manrope (`font-display`) for headings, Inter for text. Page title `text-3xl` to
`text-5xl`, section title `text-2xl` to `text-3xl`, list title `text-xl`, text
`text-base` with `leading-relaxed`, at most 70 characters a line. Sentence case;
no capital-letter labels above headings.

## Parts

- **Airport sign** (`airport-sign.tsx`): the airport's code as an airfield
  location sign, gold letters and border on navy ink. The one decorative idea;
  use it for airport codes only. A closed airport gets a plain outline.
- **Title band** (`page-header.tsx`): title and lead on mist. No photo, so it
  does not read as the airport website.
- **Split section** (`split-section.tsx`): heading left, content right.
- **Lists** (projects, news, notices, positions): rows with a line between them,
  not cards. The status or date stands left of the title.
- **Project status** (`project-status.tsx`): "Completed in 2025", "Plan from 2025"
  or "Long-term plan". Never "under way": the site cannot know what happened since.
- **People** (leadership): only a list the Authority confirmed, with its "As of"
  date. Without one the page shows the tasks of each body and no gap.
- **Notice** (`notice-list.tsx`): opening and closing dates always; the word
  Open or Closed only in the browser, because the page is built once.

## Do not

- Copy the photo heroes or the flight board of mbia.
- Show a figure, name, tender or position that GAA has not given.
- Use `gm-*` tokens or the GMS mark.
