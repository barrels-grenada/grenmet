# GMS weather site reference

**Status:** Active reference  
**Owner:** GMS (content and data); Barrels maintains the code  
**Last updated:** 2026-12-22

How each part of the GMS public weather site (`apps/web/gms`) works, moved out of
`apps/web/gms/AGENTS.md` so agents load it only when they work on that part. The
AGENTS.md file keeps the invariants and says which section to read. Paths such as
`src/...`, `lib/...` and `components/...` are under `apps/web/gms/`. Keep this file
current in the PR that changes the behaviour.

## Auth pattern

**No public sign-in, with one exception.** The weather site has no account
button in the header or nav drawer and no "Your account" block. Every page is
readable without an account. The one place that needs an account is the climate
data request form (`/climate/data-request`, lead decision on #4067): signed out it
shows "Sign in to request data", a link to `/auth/start?returnTo=...` that goes
through the one front door (auth.barrels.gd, ADR-0017, registry key `weather`,
host-only cookie `WEATHER_SESSION_COOKIE_NAME`, secret `WEATHER_SSO_CLIENT_SECRET`).
Routes: `src/app/auth/{start,callback,me,logout}`, `src/lib/auth-config.ts`. The form reads
`/auth/me` in the browser (the page stays static), locks name and email to the
account, and `POST /api/data-request` forwards to `POST /contact/me/data-requests`
with the account's token. It sends the account it shows along: 409, with the request left
in place, when another one is signed in now. Above the form stands who is signed in, with Sign out
(`POST /auth/logout`: this device, with all that was opened on it, ADR-0086).
An untouched request signs out immediately. If the person has entered text, dates
or choices, the form asks whether to sign out and lose the request or keep writing.
An unsuccessful sign-out leaves the request in place and explains what happened.
A sign-in that was not finished lands on the form with `?sign_in=expired`, and the
sign-in step says so. Do not add other sign-in entry points without a new owner
decision.

## Data sources — no database

No DB access. Two backends, never gaa-admin (it only authors into FastAPI):

- **FastAPI = weather data** (`AUTH_API_URL` + `AUTH_API_V1_STR`, no cookies):
  forecast, current conditions, the MBIA month summary behind Grenada in data
  (`fetchMonthSummary`, mapped by `src/lib/month-summary.ts`), climate indices
  from the airport register for [historical weather data](#historical-weather-data),
  NASA POWER daily rainfall and solar for `/climate/rainfall` (`src/lib/climate-daily.ts`,
  `ClimateDailyNasa`, credited as a satellite estimate, with an unavailable notice
  if the feed fails, #2425), published products (`src/lib/products.ts`,
  `src/lib/weather-snapshot.ts`); CAP alerts via `CAP_API_URL` (`src/lib/cap.ts`); OCHA event icons and their credit from `/api/cap/event-icons` (`src/lib/event-icons.ts`, empty while the `cap-oasis-event-terms` flag is off; `LiveAlertGroups` and the warning page draw them, #1308).
  Types/validators come from `@barrelsgd/api-client`; new data = new FastAPI
  public endpoint.
- **Payload CMS = the words around it** (`CMS_API_URL`, `src/lib/cms.ts`):
  desk updates, stories, questions, quizzes, Discover, the duty forecaster's note
  (a live post of kind `note`, read from `weatherNow`, with its related links), home
  settings, report write-ups, Weather now live posts. The homepage reads CMS
  content in one call (`fetchHomeContent`). The CMS holds no figures: a post's
  a post's main related link (`isMain`) is a card only for a warning or a GMS page: `components/featured-link.tsx` shows a warning (`linked-alert.tsx`, live via `fetchPublicAlert`) or a GMS page (`linked-page.tsx`, from `NAV_SECTIONS`); site addresses are built from the stored id/identifier/path (`lib/related-link-href.ts`), never the pasted host. An issued product is never a card; it stays a plain related link, and the older `linkedProduct` field is ignored. Live media are click-to-load (`components/home/click-to-load-media.tsx`,
  allowlist in `lib/media-embed.ts`; focus moves to the frame on play). The
  site enforces its Content-Security-Policy (`ENFORCED_APPS`, from 21 Dec 2026; Report-Only copy kept; reports go to the same-origin `/csp-report` route, `src/app/csp-report/route.ts`, which strips addresses to origin and path template before Sentry, ADR-0037); its `frame-src` allows
  `youtube-nocookie.com`, `facebook.com` and `w.soundcloud.com`.
- Each home section fetches copy and data separately; either may be unavailable
  without hiding the other. An unavailable feed says so. It never falls back to
  sample figures, and alert pages never render an empty list as "no alerts in
  effect".
- `PublishedProducts` groups empty categories under `emptyHeading` on
  `/weather/issued` and `/alerts/bulletins`; `emptyNote` follows them, on the
  alerts page the link to the warnings. On `/climate/historical`, a rain or
  temperature table needs at least one monthly or annual figure. The table and
  its cells both use `metricValue`. A zero counts.
- Static reference data remains in `src/lib/forecast-data.ts` (tests and the
  outage layout only) and `src/lib/events.ts`; neither may reach a public page
  as a measurement or forecast.

### Historical weather data

`/climate/historical` reads monthly and annual indices for station 78958 through
`src/lib/climate-indices.ts` (#992). The GET form accepts a four-digit `?year=`
from 1900 through the current year in Grenada. Missing or invalid values default
to the current year. The picker lists every year from the current year back to
the earliest year returned, including years without readings. An earlier direct
link stays selected and is read like any other year, because an import may have
added it. Each view reads the selected year only; every answer carries the
yearly series. While the series is unavailable or empty, the picker goes back to
2015 and keeps any earlier selection. The server process remembers one answer per
year for all visitors: a complete one for 15 minutes, one without the series for
15 seconds, beside the earlier series if there is one. A failed read keeps the last
good answer and is tried again after 15 seconds. An import shows after at most 15
minutes. The read does not forward the visitor's address, so all visitors share one
API limit.

`components/pages/climate-indices.tsx` groups TXx, TNn, Rx1day, R10mm, CDD, CWD,
R20mm, PRCPTOT, SDII, Rx5day, TXge30, TXge35 and TMm under Rain and Temperature
using plain names from `src/lib/climate-metrics.ts`. A dash means no reading.
Short totals and counts show “from N of M days”. Figures withheld under the
ETCCDI missing-day rule read “Incomplete” with a note giving the days reported.
Provisional and year-to-date labels appear separately.

`components/pages/climate-yearly.tsx` renders SVG charts and a table without
scripts. Each index needs two published years for a chart. Rain and day counts
use bars from zero, temperatures use dots on a narrower labelled scale, and
missing years appear as gaps. Figures use `Measure`.

## Routes

Seven sections, one URL root each (Bold sky IA; Alerts comes first): `/alerts`, `/weather`, `/marine`, `/climate`, `/services`, `/explore`, `/about`.

```text
src/app/
  (weather)/                     ← takeover + sky hero + day strip
    layout.tsx
    page.tsx                     ← home: today + Bold sky sections
    weather/page.tsx             ← today at /weather
    weather/[year]/[month]/[day] ← a dated forecast day
    [location]/, [location]/weather/ ← other places (see Locations)
  (pages)/                       ← standing pages, breadcrumbs + max-w-6xl
    alerts/ weather/ marine/ climate/ services/ explore/ about/
    help/ app-guide/ sitemap/ privacy/ accessibility/ disclaimer/
    plan-your-week/ search/ preview/ (CMS draft preview, noindex)
  (planned)/planned/[...planned]/ ← placeholders for nav links marked `planned` (reached by rewrites)
  (articles)/explore/            ← CMS items that 404 when missing: news, updates,
                                   reports, quiz/[slug], explained/[slug]
                                   (outside (pages) on purpose: see 404s below)
  layout.tsx                     ← root layout: masthead, footer, tab bar
  robots.ts, sitemap.ts          ← crawler exclusions and sitemap from lib/sitemap-paths.ts
  api/                           ← health, search, data-request, satellite/[id],
                                   alerts (subscribe, push, rss, geojson),
                                   newsletter (subscribe, preferences)
```

- **404s and streaming:** a `loading.tsx` streams its response
  before a page's `notFound()` runs, so that status is 200 (Next docs,
  "Status codes"). `(pages)/loading.tsx` covers the standing pages, so the
  planned placeholders (`(planned)/`) and the CMS items (`(articles)/`) live
  outside it: a missing item there is a real 404. Never add a loading file above
  a route that must 404 for an unknown URL. Trade-off: those routes have no
  navigation skeleton (the previous page stays until the item arrives).
  Static event pages and CAP alert ids under `(pages)` still answer 200 when
  missing (not fixed).
- **Unknown URLs never reach a page:** a `notFound()` thrown
  while a page renders on the server (every gms page is dynamic: the root
  layout reads live alerts) makes Next 16 send an empty error document
  (`<html id="__next_error__">`) that stays blank until JavaScript runs. So no
  catch-all may sit at the site root: an unknown URL must match no page, and
  Next then serves `app/not-found.tsx` rendered on the server, status 404. The
  planned placeholders live under `/planned` and each planned link is rewritten
  there (`lib/planned-routes.ts`, `next.config.ts`); `/planned/*` is internal
  (`noindex`, canonical is the public address, never linked). `route-structure.test.ts`
  guards that no catch-all sits at the root, and `planned-routes.test.ts`
  enforces that no real route serves a planned address. The root single-segment
  `(weather)/[location]` route has `dynamicParams = false` and calls
  `notFound()` for other slugs: it answers unknown one-segment URLs with the
  server-rendered 404 only while it is prerendered (the enabled places are
  generated; Next's router rejects every other slug). With Carriacou
  enabled, recheck `/this-page-does-not-exist` with curl after a build. A CMS item
  or other dynamic page that calls `notFound()` for a missing item still gets
  the empty error document (not fixed).
- **Masthead and /alerts status:** the CAP warnings and the GMS
  outlook's Green counts are separate promises. `WithStatus`
  (`components/with-alerts.tsx`) shows a warning at once and awaits the outlook
  only when no warning is in effect. `fetchGreenStatus` / `fetchGreenAlerts`
  (`lib/green-status.ts`) never reject; an unread or incomplete outlook is never
  "No active alerts". CAP must answer HTTP 200 to count as a complete feed.
  Other responses put the alerts in the unavailable state. The outlook call is
  cached per request; a short revalidate is a possible later improvement.
- **Canonical and Open Graph:** root metadata (`lib/site-metadata.ts`) sets
  `alternates.canonical: "./"`, which Next resolves against each page's own
  path. Share titles for pages without their own `openGraph` use the site name.
- **Moving a route:** add the old prefix → new home to `ROUTE_MOVES` in
  `src/lib/route-moves.ts` (it feeds `next.config.ts` redirects); never delete
  a public URL without one. `route-moves.test.ts` fails if an old route is still
  served or a destination has no page.
- **Nav:** `NAV_SECTIONS` in `src/lib/nav-sections.ts` feeds the mega menu,
  drawer, sitemap, breadcrumbs and section index pages. A link to a page that
  does not exist yet is marked `planned` and served by `planned/[...planned]`
  through a rewrite;
  `nav-sections.test.ts` fails if a built link has no route or a planned link is
  shadowed by one. Build the page, then drop `planned`.
  A built page whose product is not issued yet (its page says "Not yet available
  from GMS") is marked `coming()` instead: it keeps its real route (`isComing`).
  The helper name (`link`, `coming`, `planned`) is the only record of a page's
  status, so a finished page moves by changing it to `link`. An unfinished page
  is left out of the menu, the drawer, the section index pages and the footer
  (`isUnfinishedPath`) and out of the HTML sitemap; no page announces it (owner,
  23 Dec 2026). Its sentence (the fourth argument; no dates) says for the team
  what it will hold. Site search and its address keep working.
  Moved or retired addresses go into `ROUTE_MOVES` (for example the product
  archive moves to `/weather/archive`, disaster management, construction, education
  and media move to `/about/…`, and `/alerts/marine`, `/alerts/advisories`,
  `/alerts/cyclone/archive` and `/about/services` are retired).
- **Words for alerts:** the green-level products GMS issues
  are **GMS alerts**; yellow, orange and red notices are **warnings** (CAP).
  Each hazard page (`/alerts/bulletins/<hazard>`) shows both, with a
  how-to-prepare link from `src/lib/hazard-pages.ts`. A page about one hazard
  also names the real warnings that it does not list ("Other warnings in effect",
  `AlertGroups` with `only`), with or without a list of its own. While another real
  warning is in effect an empty list says only "No warnings are listed under this
  category", never that there is no warning for the hazard. A warning that starts later
  (`later`) has its own list with its start, turns the calm colour grey and gives no level
  or number: "1 alert starts later" stands in place of "No active alerts". A Cancel message with a
  text of its own has a page: grey, "Cancelled", its own instructions, the reason and
  a link to the warning; without a text its address opens the warning it cancels
  (`cancelledWarning`: the first it names, since it also names replaced messages). The text of a warning is chosen as the feed chooses it
  (`partOnPage` of `packages/gms/src/warning-parts.ts`): the most severe part in effect,
  else the one to come, with its start. Every other part that is not over has its own
  level, times and advice under "Other areas". An ended warning gives its times and never
  says "In effect now"; the advice of a Cancel message counts from the start to the end of its text. An All
  Clear says "All clear", whatever its severity. A page that leaves the
  menu but still redirects goes into `RETIRED_MENU_PAGES` in
  `packages/gms/src/link-recognition.ts`, so a stored CMS link stays a page and
  not a warning identifier.
- **No invented figures:** the public site never
  shows invented or sample figures; every page shows real data or an honest
  notice. A page or home section whose product is not yet issued keeps
  its structure and explanatory text and renders `<PlaceholderNotice />`
  ("Not yet available from GMS"; `compact` inside an otherwise live page; the
  optional `source` prop links a live page meanwhile). Never put placeholder
  numbers, tables or stat tiles beside it. The sky hero shows real register
  and issued-forecast values only, sun times computed by `src/lib/sky.ts`, and
  "Not available yet" for fields no feed carries (UV, AQI, tides, swell, rain
  chance, gusts, rainfall). "Plan your week" (a compact card in the From the
  Desk row after the official cards, `SectorDeskCard`, shaped like a desk post:
  GMS byline and update time, a bold line and short text written by
  `weekSummary`, the picture area, one row of six sector icons coloured by level
  and "See the whole week"; its picture, like an official card's when no desk post has one, is the CMS "Card pictures" one for that kind (`cardPictures`, #1149), else the standard photo in `lib/stock-pictures.ts`; hidden with the `explore-today` switch; with the desk
  hidden it stands alone under that heading without its byline; the full view is
  the `/plan-your-week` page, `SectorWeek`, with each item's "What to do") shows, per
  sector, the GMS alerts and CAP warnings that apply over the next seven days
  from FastAPI `GET /wxproducts/public/sector-outlook` (`fetchSectorOutlook`,
  tiles built by `lib/sector-outlook.ts`; the six sectors are `SECTORS` in
  `@barrelsgd/gms/sectors`). An untagged item shows under every sector as
  "Affects everyone"; an unreachable feed says so and a partial one says the
  lists may be incomplete (the notices sit together in one status region); the
  card shows "Updated" with the outlook's `as_of` in Grenada time. Only a complete
  outlook can say a sector or the week is empty. In a complete, empty week, the card
  says the sectors can plan as normal only while a public forecast is in force
  (`hasForecastInForce`). Otherwise it says there are no alerts or warnings this week
  and there is no current public forecast to show. Nothing is typed in the CMS.
  Tests: `placeholder-notice.test.tsx`, the "hero readings" block in
  `sky-hero-panels.test.tsx` and `data-sections.test.tsx` guard this.
- **Home hero:** a card for the selected tab
  (`components/home/hero-card.tsx`), the tabs (Now, then five days, at every
  width) and the selected tab's details panel (`SkyHero selected=`). Phones
  stack card, tabs, panel and keep one height on every tab (`ByTab` stacks the
  panels); wider screens put the card on the left and the tabs over the panel
  on the right, as short as the selected tab (`ByTab fit`). Now card: "Now ·
  station" (or "Last observed …" past two hours), temperature with the day's
  lowest and highest so far either side (an older reading names its day), sky (observer's words, else cloud),
  feels like and wind with gusts, one line when the lowest or highest is provisional
  (its hour is not accepted yet) or still to come ("Highest today: first reading at
  14:00"), and a link to today's forecast. Day card:
  date, on today the time of issue (day, date and time; marked when it is from
  another day or missing), low, high, chance of rain, sky, wind with gusts, the forecaster's
  sentence. Tabs: high, a filled sky icon (`sky-glyph.tsx`) on the line, rain
  chance, low, then day and date. Panels (`lib/hero-readings.ts`) hold only
  what the card does not: Now = humidity, dew point, pressure with its trend,
  visibility (with haze or dust words), cloud base, rain over the register's
  period; a day = sunrise, sunset, high and low tides (each time over its
  height), seas, swell. A missing item is left out, never a dash. The hero card,
  moon card, live posts, desk cards and the seven-day table on
  `/weather/sun-and-sky` use a.m./p.m. (`lib/clock.ts`). Day tabs keep the
  24-hour clock. Times use the body font. No UV, air quality or warnings here.
  The table and the homepage use `sunTimes` for Point Salines. The separate
  `moonPhase` helper in `lib/sky.ts` follows the almanac's Grenada phase dates
  and uses the marine form's names. The table starts
  on today's Grenada date at request time. The almanac API exists (`/api/v1/almanac/public/astronomy`), but the homepage sky card still shows "Moon and tides coming soon" (`components/home/discover.tsx`, owner decision 5 Nov); changing that text is an owner call, and whether the almanac table holds figures on each environment is not checked here. No other hero tabs
  (marine lives at `/marine`). The website has no bottom tab bar;
  `MobileTabBar` is kept for the app.
- **Units:** every hero measurement is metric or imperial,
  metric until a visitor chooses (owner first chose imperial, then metric) (switch in the top corner of the home hero card, above the tabs, `components/units-toggle.tsx` placed by `components/home/sky-hero.tsx`; only the home page has the switch, and other pages show the saved choice; saved in `localStorage`
  `gm-units`). The API sends WMO units (°C, knots, metres, km, hPa, mm). A figure
  is a `Measure` (`lib/units.ts`) rendered by `components/measure.tsx` in both
  systems; `globals.css` shows one by `<html data-units>`, so static pages never
  flash. Forecast panels show only what a forecast issues (wind, gusts, chance of
  rain, seas, swell, sun, tides). The 3-day forecast, current conditions,
  observations and sea-state tables are on the switch too (`lib/weather-pages.tsx`
  builds their cells as `Measure`; `InfoTable` and `StatTiles` take nodes).
  The heat page's sentence about 31°C is a `Measure` too (`Prose` takes nodes
  as well as text, for this). Still hand-typed metric text: the tropics-season
  table. New numbers go through `Measure`. The issued copy at
  `/weather/issued/[id]` is an exception. `ForecastReading` preserves the
  issued text and temperature precision regardless of the visitor’s unit choice.
  Plain-text consumers see both renderings: search snippets, link previews,
  copied text and `textContent` read the metric and the imperial figure side by
  side, because CSS hides one, not the markup (`components/measure.test.tsx`
  pins this). So nothing built for metadata, JSON-LD, `alt`, `title` or
  `aria-label` may come from `Measure` or `bothUnits`. When such a string needs
  a number, use `formatMeasure(measure, DEFAULT_UNITS)` (metric) explicitly.
  `Reading.value` and `Condition.value` are that metric text. The forecast
  fallback's Max/Min Temp and the MBIA midday observation carry a `measure`
  (`lib/forecast-selection.ts`); its wind and sea-state text stays as the
  forecaster typed it, since the feed sends no numbers for it (an API change
  would be needed).
  The panels under the hero tabs are all rendered, stacked in one grid cell
  (`ByTab`, `hero-selection.tsx`), so the hero keeps the tallest panel's height
  and a tab change never moves the page. Only the selected panel is visible.
- **Bold sky:** the sky gradient and `bg-gm-scrim` are for the home hero only;
  see `docs/design/gms.md`.
- **Locations:** places live in `src/lib/locations.ts`, keyed internally by airport
  locator (TGPY, TGPZ) with readable slugs. The default place (Grenada) uses the
  unprefixed URLs; others get `/<slug>` routes (`(weather)/[location]`,
  `dynamicParams = false`). Enabled today: Grenada (MBIA station) and Carriacou
  & Petite Martinique (`station: null`, no observing station). A place with no
  station shows the national forecast, labelled "National forecast for Grenada,
  Carriacou and Petite Martinique", and its Now card says "No observing station
  here": never a reading, never a station name. To add a place: wire its data in
  `src/lib/location-data.ts`, then set `enabled: true`. The switcher appears only
  when two or more places are enabled. The sitemap lists each enabled place's
  home and `/weather` page. Never show another station's reading for a place.
- **Search:** `SiteSearch` (masthead button or `/`) ranks `NAV_SECTIONS` pages plus
  published CMS articles from `/api/search` (read-only proxy) with
  `src/lib/search.ts`. New menu pages are searchable automatically. `SiteSearch` is only the button and the key; the dialog (`site-search-dialog.tsx`) is fetched on first use with a plain `import()` the component holds (warmed on hover or focus), so the command list and dialog code stay out of every page's first load. Not `next/dynamic` or `lazy`: those cache a failed download and throw it into the page. While it loads the button is `aria-busy` with a polite "Loading search…" status; a failed download is reported and sends the visitor to `/search`, and the next open tries again.
- **Dark mode:** `<html class="gm-site">` scopes the GMS dark
  palette. The site opens in light (`ThemeBootScript` defaults to `light` in
  `layout.tsx`) and does not follow the device. It is the one deliberate exception to the follow-the-device rule (owner, #2506) until a dark design exists. `ThemeToggle` (main bar beside search
  and the alert pill, and the drawer) switches between light and dark only; there is
  no Auto or system choice. A stored old `system` choice is moved to light on the
  first load (`theme-toggle.tsx`). Shared theme state comes from `@barrelsgd/theme`. Headings use
  `text-gm-heading`, not `text-gm-navy`; printable products sit in `.gm-paper`.

- **Provenance and staleness (foundations plan NFRs):** every public data block
  carries `<Provenance>` (`components/pages/provenance.tsx`): source, observed or
  issued time in Grenada time, status (issued for a forecast, which is verified only afterwards; checked and accepted, or provisional, for an observation; external) and, for
  external sources such as NOAA GOES, "Not a GMS product". Limits live in
  `lib/freshness.ts`: observations two hours (`OBSERVATION_STALE_AFTER_MS`,
  hourly SYNOP), forecasts judged by their valid-to time (`forecastValidity`;
  12 h since issue only when no valid-to is given), satellite 30 min. A stale
  or expired product says so in words ("Observed 3 hours ago (11:00 a.m. AST)
  — older than usual", "This forecast expired at …; the next issue is due …",
  via `observationNote` / `validityNote` and `FreshnessNotice`), never only by
  colour. Home page exception: the hero Now card carries only its top line ("Last observed …
  · provisional") and Grenada in data only its caption; detail pages keep the
  full block. GMS forms store offset-less
  Grenada times; read them with `parseGrenadaTime`, never `new Date()`.
- **Draft preview:** `/preview?token=` (`app/(pages)/preview`) shows one unpublished
  post as it will read. The CMS signs the link (two hours, the CMS's own secret)
  and checks it; this app holds no secret. `lib/cms-preview.ts` sends the token to
  the CMS's `GET /api/public/preview`, refuses a malformed token without asking,
  and reads the CMS's 404 as invalid (forged, expired or deleted). The page renders
  through `CmsArticleBody`, the same body as the published article, with a banner
  saying it is a draft. It is `noindex`, `no-store` (page metadata and the
  `next.config.ts` header), never in the sitemap or nav. Set the CMS's
  `GMS_PREVIEW_URL` to this page's address. Tests: `lib/cms-preview.test.ts`
  (expired, forged, malformed, outage), `app/(pages)/preview/page.test.tsx`.
- **Missing CMS items:** `src/proxy.ts` runs only on the CMS
  item addresses (`/explore/news|updates|reports/...`, `/explore/explained/<slug>`,
  `/explore/quiz/<slug>`). On a full page load it asks the CMS's public list
  endpoint whether the item exists (`lib/cms-item.ts` maps the address to the
  slug, `lib/cms-item-exists.ts` asks; found items are kept 60 s, missing ones 10 s
  so a newly published item shows within seconds, "could not tell" 5 s); a missing
  item is rewritten to Next's `/_not-found`, rendered on the server with status
  404. Reason: a `notFound()` thrown while a dynamic page renders makes Next 16
  send an empty error document (`<html id="__next_error__">`) that only fills
  in with JavaScript; moving live data into Suspense or a segment `not-found`
  does not change that. Client navigations and a CMS that cannot answer fall
  through to the page (which shows its "cannot be retrieved" message).
- **Satellite:** `/weather/satellite` reads FastAPI `wxwatch/public/latest`
  (`lib/satellite.ts`) and shows images through `app/api/satellite/[id]` (a proxy;
  the API host and bucket are never exposed). No image is the "Not yet available"
  notice; an unreachable feed is the unavailable notice. The home panel and
  `/marine/sea-conditions` keep the same two cases apart for each feed (`feedToCome`).
- **Storm mode:** the CAP feed proxies pass on how long the API says a feed may be kept;
  the satellite proxy sends the header in `lib/storm-cache.ts`; alert pages and errors are
  `no-store`. Setup: `docs/operations/cloudflare-storm-cache.md`.
- **Shared answers:** visitors of the same 8 seconds share one read of the
  readings, month summary and satellite list (`lib/shared-read.ts`). A failure
  is shared for two seconds. Only what is the same for everyone: a module that uses it may
  not touch cookies, headers or tokens (`shared-answers.test.ts`). Nothing that names a
  warning is shared: not the reads in `lib/cap.ts`, the products or the outlook, or a
  cancelled warning would stay. Nor words that people write, which can name one: the forecast
  and all CMS content.
- **Open pages:** `KeepCurrent` (root layout) asks `/api/alerts/version` about four times a
  minute. Askers who arrive while the warnings are being read share the next read
  (`lib/next-read.ts`), so nothing is kept and no answer comes from a read that began before
  its question. It calls `router.refresh()` when the warnings changed, when
  the reader comes back to the page, and every two minutes. A page
  with `ReadOften` (the weather and alert layouts, small craft, "Plan your week", `LinkedAlert`)
  refreshes within 30 seconds
  in any case, because it shows more of a warning than the version tells.
  `warning-age.test.tsx` plays the promised times through. It never refreshes without an
  answer, because Next.js would then replace the page with the browser's error page; after 30
  seconds of silence it says that the page stopped updating, and a list
  says of a warning past the end shown that other areas may still be under it, never "Ended"
  (`in-force.tsx`; use `useInForce`, `EndPassed` or, with all parts, `AsPartsChange` on a new
  surface). Once a start may have passed or a listed part has ended, a part the feed did
  not show could be more severe. The status is "Alerts unavailable" unless a red warning
  is still known to be in force. The warning cards stay. The warning page and the box in a
  post drop their "In effect" labels while their status is uncertain. Put any text that says
  nothing is in effect in `WhileKnown`, and a level's name in `LevelHeading`.

## Forms

`/climate/data-request` renders `DataRequestForm` (`components/pages/data-request-form.tsx`), which posts to `src/app/api/data-request/route.ts`, a validate-and-proxy handler for FastAPI `POST /api/v1/contact/me/data-requests` with the token of the signed-in account (stored, emailed to `GMS_DATA_REQUEST_RECIPIENT`, confirmation to the requester). Schema in `src/lib/data-request.ts`; a sign-in and consent are required. When the sign-in ended while the form was open, the text stays on the page and the sign-in opens in a new tab; the request then goes out only for the account the form was opened with.

`/climate/newsletter` has the GMS Weather Brief sign-up (the daily newsletter; name decided 5 Dec 2026, #1240) (`NewsletterSignup` -> `src/app/api/newsletter/subscribe/route.ts` -> FastAPI list `gms-newsletter`, double opt-in, Turnstile when enabled; the consent wording is `NEWSLETTER_CONSENT` in `src/lib/newsletter-signup.ts`; accepted sign-ups count as `newsletter_signup_submitted`). `/alerts/get-alerts` has email sign-up (`AlertEmailSignup` -> `src/app/api/alerts/subscribe/route.ts` -> FastAPI list `gms-alerts`, double opt-in) and a "Get browser notifications" button (`BrowserNotifications` -> `src/app/api/alerts/push/route.ts`, service worker `public/sw.js`). The service worker is registered and permission asked only on the button click. CAP stays the source. WhatsApp and SMS are not offered.

Both lists send readers to `/subscribe/status?result=` after confirmation.
`ROUTE_MOVES` matches this before `/subscribe` and keeps the query on the
redirect to `/alerts/get-alerts`. The API does not identify the list, so
`AlertSignupResult` announces the outcome without naming one. It handles
`confirmed`, `expired`, `invalid` and the older `unsubscribed` result.
Missing or unknown results leave the page unchanged. Current unsubscribe
links open the API's own confirmation page (ADR-0052).

The status link is excluded from robots crawling and the sitemap. Only the
version of the sign-up page with a `result` query gets `noindex`.

Every form route reads its body through `src/lib/read-json-body.ts` (`application/json` only, 415 otherwise; 16 KB cap, 32 KB for the data request, 413 over it) and, for the anonymous writes, refuses a request whose `Origin` is not the site's own (403). A new write route there does the same.

## Key dependencies (unique to this app)

- `lucide-react` — icons (migrated off `@heroicons/react`)
- `motion` — still a dependency, but nothing imports it: the phone menu fades with CSS (`gm-menu-sheet` in `globals.css`, off under `prefers-reduced-motion`) and `NavDrawer` unmounts on `animationend`. Do not import `motion/react` in anything the root layout renders: it adds the library to every page. Warning surfaces use plain CSS too.

## Special conventions

- Name a forecast day by its date (`relativeDay` in `src/lib/clock.ts`, Grenada time), never by its place in the list: until the 07:00 issue the first day is yesterday. Open pages render `KeepCurrent`, so a page moves on after midnight.
- A forecast without chosen Conditions takes its sky from known words (`conditionFor`), never from "clear"; with none it shows no condition word and no picture.
- Forecast days come from the FastAPI public forecast (`src/lib/weather-snapshot.ts`); `src/lib/forecast-days.ts` maps them to `/weather/YYYY/MM/DD`.
- `src/lib/utils.ts` contains date utilities shared across components.
- Interactive components use Base UI primitives (`@base-ui/react`, via `@barrelsgd/ui` where wrapped): the mega menu, drawer accordion.
- Playwright smoke tests live in `e2e/` (`smoke.spec.ts`) and are excluded from Vitest; run them from the repo root with `pnpm e2e` while `pnpm dev:web:gms` is up.

## Cloudflare Workers (ADR-0073, #2653)

Additive and off: `wrangler.jsonc`, `open-next.config.ts` and `scripts/build-for-workers.mjs` build a Worker (`pnpm run build:cf`, `preview:cf`) deployed by `.github/workflows/deploy-gms-workers.yml`; Docker `web-gms` stays the live service until the owner cuts the domain over. The Workers build turns image optimisation off (`BARRELS_WORKERS_BUILD=1`). Runbook: `docs/operations/gms-on-workers.md`. Detect Workers with `isCloudflareWorker()` (`src/lib/runtime.ts`; true on workerd's user agent or `BARRELS_RUNTIME=workers`); server code must not use Node APIs workerd lacks.

Public weather reads use manual redirect mode for compatibility with the pinned Worker date. The JSON readers treat a redirect as unavailable. The product PDF proxy returns its existing 503 for an upstream redirect. The local Workerd test checks that the API redirect destination receives no request. [Cloudflare Worker redirect handling](https://developers.cloudflare.com/workers/runtime-apis/request/#redirect-handling).
