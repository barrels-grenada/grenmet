# Cloudflare storm cache runbook (GMS public site)

**Status:** Active runbook. The rules are scripted in `scripts/production/cloudflare-cache-rules.py` and were applied with the other cache rules (see the [proxy runbook](cloudflare-proxy.md) status); differences between the live zone and the script are tracked in #2941. The outage copy has **no recorded drill** yet: until one passes, treat it as unproven  
**Owner:** Barrels Grenada engineering  
**Last updated:** 2026-12-28  

Goal: during a storm many people read the site at once without overloading the server.
During an outage satellite images stay readable, and nothing old about a warning looks
current. Free plan features only.

**Owner decision (2026-11-15):** during storms Cloudflare may cache public,
same-for-everyone weather feeds for about a minute (alerts, satellite), and
static assets longer; never anything signed-in, personal, or that changes data.
This resolves decision 2 of the [Cloudflare proxy runbook](cloudflare-proxy.md).

## How old a warning may be

The most time after a warning is published (new), replaced by an update (changed) or
cancelled, and after it starts or ends by its own time, in all or in one of its areas. The
time that the page or feed needs to load comes on top.

**The rule: no page and no feed shows an old warning for longer than v1.31.0 does.** That
release is the "before" column.

### Normal use

| Where | New, changed or cancelled | Starts or ends by its own time | Before |
| --- | --- | --- | --- |
| Weather site, a page that is opened or reloaded | at once | 5 s | at once; 30 s |
| Weather site, open and visible: the home page, `/weather`, the pages of a place | 30 s | 35 s | 30 s; 60 s |
| Weather site, open and visible: everything under `/alerts`, small craft, "Plan your week", and a page that shows one warning by a link | 30 s | 35 s | never, it did not read itself again |
| Weather site, any other open page: the warnings in its masthead | 15 s | 20 s | never |
| Weather site, any other open page: a bulletin or an outlook in its text | 2 minutes | 2 minutes | never |
| Weather site, a page in the background | asks nothing; it asks as soon as it is visible | the same | the same |
| Alert site (`apps/web/cap`), a page that is opened or reloaded | at once | 5 s | at once; 30 s |
| Alert site, a page that is open | it does not read itself again; after 5 minutes it says that it may be out of date | the same | the same |
| Feeds: RSS, GeoJSON, map, `latest-active`, on every host | 15 s | 15 s | 60 s; 90 s |
| Feeds: `alerts`, `past`, one alert | 15 s | 15 s | 60 s |
| CAP XML | 15 s | does not change | 60 s |

"At once" depends on the API dropping its copies when a warning is published or cancelled.
If Redis fails in that moment, the copies live on for the 5 seconds that they have.

**During the deploy that brings this:** a copy of a feed from before it can live up to
60 seconds at Cloudflare. While old and new API servers run side by side, a cancellation can
be seen up to 5 seconds late. To end the first at once, clear the feed addresses by hand after
the deploy: Cloudflare, zone `barrels.gd`, Caching, Configuration, Custom Purge, URL.

### Outage

| Where | The API does not answer | The whole server, or the reader's connection, does not answer | Before |
| --- | --- | --- | --- |
| Weather site, a page that is opened | "can't be retrieved", never an old warning | no page | the same |
| Weather site, an open page | the same words within 30 s on the pages that show warnings, 15 s in the masthead of any other | it keeps what it shows. After 30 seconds without an answer it says that it stopped updating, since when, and whether a start or an end shown on it has passed since. Past the end that a list shows, the warning is called neither in force nor ended, because it may go on in another area. Once a planned one was due to start, the page no longer says "later" or "not yet" | API: the same within 30 s. Server: the browser's error page within 30 s |
| Alert site, a page that is opened | the last good answer, six hours old at most, marked as not live and with its time; parts that are over are left out. It can hold a cancelled warning or lack a newer one | no page | the same |
| Alert site, an open page | after 5 minutes it says that it may be out of date | the same | the same |
| All feeds | an error, no old copy | an error, no old copy | the same: the outage copy that was meant never worked (below) |

The open page of the weather site in an outage of the server is the one place where a
warning stays longer than before: it stays under a notice, where the reader had an error page
(see "An open page").

Tests: `apps/web/gms/src/components/warning-age.test.tsx` plays the rows of the weather
site in normal use through with the real reads and the real open page: every second, for
pages opened at many moments, with the longest and the shortest random waits, also for
warnings that are cancelled seconds after publication and for a warning of which one area
ends first. `keep-current.test.tsx` and `in-force.test.tsx` have the outage rows.
`apps/api/fastapi/tests/cap/test_public_cache_headers.py` publishes,
updates and cancels a warning, and reads every feed and its header. What Cloudflare does
with the headers is not tested.

## Rules for a kept copy

1. Copies of an answer about warnings live 15 seconds at most, all of them together. Pages
   use only the API's copy, which is dropped when a warning is published or cancelled.
2. No such copy is served during an outage. Each Cloudflare location keeps its own, so an
   old one could hold a cancelled warning or lack a newer one, and a program that reads
   it does not look at its date.
3. Nothing a signed-in person sees is kept or shared.

| Who keeps it | How long | Where |
| --- | --- | --- |
| API (Redis) | 5 s; publishing and cancelling drop it at once | `PUBLIC_FEED_TTL_SECONDS`, `src/cap/cache.py` |
| Cloudflare, feeds | 8 s, less after a slow read | `src/cap/edge_cache.py` |
| Weather site, for all its visitors | nothing about warnings, and no words that people write, because they can name one: forecast, notes, live posts, stories. Readings, month summary and satellite list: 8 s | `apps/web/gms/src/lib/shared-read.ts` |

Each time counts from the start of the read, and ends at a fixed moment. 5 + 8 seconds is the
longest for a feed, with two left for the way. Tests fail when a sum passes 15. The first two rows are in
`apps/api/fastapi`.

**What this saves in a storm:** the API keeps each list of warnings for five seconds, so
most readers get a kept one. Readers who come at the moment that none is kept each have it
built, until the first is ready. The readings, the month summary and the satellite list are
read once in eight seconds for all visitors. The forecast and the homepage content are read for
each page, as before. It does not save page views: an open weather page is drawn
again every half minute, as before.

## What the origin sends

`stale-if-error` is the outage copy, used for pictures only. Cloudflare ignores it, and
`stale-while-revalidate`, when the same header holds `s-maxage`, `must-revalidate`,
`proxy-revalidate` or `no-cache`
([Cloudflare: revalidation](https://developers.cloudflare.com/cache/concepts/revalidation/#directives-that-disable-stale-while-revalidate)).
Until 24 December 2026 every header here had `s-maxage`, so there was no outage copy.
**Never add one of the four to a header with an outage copy in this table.** With `max-age`
alone the browser follows the same time, counted from when Cloudflare got the copy (`Age`).

Answers about warnings have `must-revalidate` for that reason. Once such a copy is eight
seconds old, a reader waits for the new answer, also when somebody else has already asked
for it. By Cloudflare's documentation it serves an expired copy during that wait only with
`stale-while-revalidate`, which these answers don't have. It also says that Always Online
switches `stale-if-error` off, so `stale-if-error=0` alone would not be enough. Not tested at
Cloudflare. No rule of its own is needed for this: the free plan has ten cache rules, and
staging and production use five each.

In the API rows the 8 is the most: the seconds that the read took are taken off, so 7 is usual.

| Host | Path (GET) | Cache-Control |
| --- | --- | --- |
| api | `/api/cap/rss.xml`, `/alerts.geojson`, `/active-map`, `/latest-active`, `/alerts`, `/past`, `/alerts/{identifier}`, `/{identifier}.xml` | `public, max-age=8, must-revalidate, stale-if-error=0`: no outage copy, and no expired one while Cloudflare asks for a new one. RSS (`description`, `lastBuildDate`) and GeoJSON (`generated_at`) say when they were written. RSS holds the newest 100 warnings and the newest 100 cancellations |
| api | `/api/cap/event-icons` | `public, max-age=8, stale-if-error=86400` |
| api | `/api/cap/warnings`, `/api/cap/alerts/{identifier}/attachments/{kind}` (60-second signed redirect) | `no-store` |
| weather | `/api/alerts/rss`, `/api/alerts/geojson` (CAP feed proxies) | what the API says; errors are `no-store` |
| weather | `/api/satellite/{id}` (GOES image proxy) | `public, max-age=60, stale-while-revalidate=60, stale-if-error=86400`; errors are `no-store` |
| weather | `/alerts` and `/alerts/*` (pages) | `private, no-store`, so the browser can't bring back a cancelled warning. Cloudflare caches no HTML page either: Next.js serves an RSC payload and an HTML page at the same URL and Cloudflare ignores `Vary` |
| weather | `/api/alerts/version` (what an open page asks) | `no-store` |
| cap | public pages | `public, no-cache`; the server shows its own last good answer with its time (`src/lib/feed-client.ts`). Cloudflare caches nothing on this host |
| cap | `/feeds/*` | what the API says |
| api | `/api/v1/wxwatch/public/latest` | `public, max-age=60, stale-while-revalidate=60, stale-if-error=86400`; each picture has its `observed_at` |
| api | `/api/v1/wxwatch/public/images/{id}` | `public, max-age=60, stale-if-error=86400` (signed redirect: `no-store`) |

The flight board (`/api/v1/flights/board`) still sends `s-maxage` with
`stale-while-revalidate`, so its background refresh does not work either. It is not
part of the storm set.

## Cloudflare settings

The cache rules are scripted: `scripts/production/cloudflare-cache-rules.py`
(plan by default, `--apply` to write; order of work in the
[Cloudflare proxy runbook](cloudflare-proxy.md), step 4). Its last rule,
`grenmet-<env>-storm-feeds`, runs after the "never cache" rule and makes only
these requests eligible for cache:

- `GET` on `weather.<domain>`: `/api/alerts/rss` and `/api/alerts/geojson` exactly, `/api/satellite/*` (feeds only; never the `/alerts` HTML pages);
- `GET` on `api.<domain>`: `/api/cap/*` (public feeds; the staff routes are
  `/api/v1/cap/*` and stay uncached) and `/api/v1/wxwatch/public/*`;
- and never when the request has a session cookie (`_session`,
  `payload-token`), an `Authorization` header or an `Origin` header.

Edge and browser TTL are "use cache-control header if present, bypass cache if
not", so the origin headers above set the time and anything unmarked is never
stored. Not cached: `/api/alerts/push` and `/api/alerts/subscribe` (sign-ups),
everything else under `/api/`, every other host, and router aliases such as
`api.weather.gd` (the rule names this environment's hosts only).

1. **Always Online stays off** (Caching > Configuration). While it is on, Cloudflare
   ignores `stale-if-error` and `stale-while-revalidate`
   ([Cloudflare: cache-control](https://developers.cloudflare.com/cache/concepts/cache-control/)).
   It would also show pages from the Internet Archive, without a word on expired warnings.
   This runbook advised the opposite before 24 December 2026, so check the live setting.
2. **"Serve stale content while revalidating"** in the storm rule must not be switched
   off, or satellite pictures wait for the origin.
3. After applying, check a path twice within eight seconds on production (staging sits
   behind Cloudflare Access and may not cache like production):
   `curl -s -o /dev/null -D - https://weather.barrels.gd/api/alerts/rss | grep -i 'cf-cache-status\|cache-control\|^age'`.
   Expect `MISS` then `HIT`, and `BYPASS` or `DYNAMIC` with
   `-H 'Cookie: weather_session=probe'`.

## Outage drill (15 minutes)

Only this proves the outage copy of the satellite pictures. It makes one picture
unreachable for a few minutes and stops no server, so it needs no warning in effect. Do it
with Always Online off, and write the date and the result here.

**Do not stop the web container for it.** Traefik forgets a stopped container and answers
404, and Cloudflare keeps the outage copy for a 5xx answer or an origin that it cannot
reach ([Cloudflare: cache-control](https://developers.cloudflare.com/cache/concepts/cache-control/#revalidation)).
For the same reason there is no outage copy while only the weather container is gone and
the rest of the server runs.

1. Pick a picture address, `https://weather.<domain>/api/satellite/<id>`. Load it twice with
   `curl -s -o /dev/null -D -` (not `-I`: the rule is for GET); `cf-cache-status` must be
   `HIT` the second time. The copy is kept per
   Cloudflare location, so use the same connection throughout.
2. In Cloudflare, Rules > Origin Rules, add a rule for exactly this host and path that
   rewrites the destination port to one that the server keeps closed.
3. Wait two and a half minutes, so that the copy is older than its 60 seconds and the 60 of
   background refresh. Load the picture again, and allow it half a minute: it still answers,
   with `cf-cache-status: STALE` and a growing `age`. An error means that the outage copy
   does not work.
4. Delete the rule. Within a few minutes the picture answers `MISS`, `EXPIRED` or `HIT` with a
   small `age`.

| Date | Result |
| --- | --- |
| none yet | |

## An open page

`KeepCurrent` (`apps/web/gms/src/components/keep-current.tsx`) asks
`/api/alerts/version` every 12 to 15 seconds while the page is visible. It reads the page
again

- when the warnings in the masthead changed, or can't be read any more;
- within 30 seconds in any case, on a page with `ReadOften`: the weather pages, everything
  under `/alerts` and a page that shows one warning by a link. These show more of a warning
  than the version tells, such as another area that ends first. **Put `ReadOften` on any new
  page or part that shows a warning;**
- every two minutes on any other page;
- at once when the reader comes back to the page, also after a few seconds.

These times count from the start of the question, so slow answers don't add up. One slow
check can still make a reading of the page up to 8 seconds late: the page waits for the
answer, because a reading without one could bring the browser's error page. A clock that is
set back, on the phone or the server, does not stretch them either. After a return to a
release without `/api/alerts/version` (404), the page reads itself again within half a
minute, once its own address answers.

It never reads the page again without an answer, because Next.js would then replace it with
the browser's error page. The page then keeps its last warnings, on four conditions:

1. The notice stands above every warning and stays in view while the reader scrolls; the
   masthead makes way for it. Only a newly read page takes it away: the light
   check can answer while the page itself still hangs. It also comes when such a reading
   takes more than 30 seconds.
2. It gives the time of the last update and says that warnings may have changed.
3. It never says that nothing is in effect. With no warning on it the status is "Alerts
   unavailable", the lists say that the page can't tell, and an all-clear reads "All clear
   issued" (`WhileKnown` and `LevelHeading`).
4. Past the end that it knows, a warning is not shown as in force
   (`apps/web/gms/src/components/in-force.tsx`). The lists get one part of each warning, with
   the end of that part, so they never say "Ended": the card says that this end has passed
   and that other areas may still be under the warning. The status then says "Alerts
   unavailable", never a lower level or "No active alerts", unless a warning at least as
   severe is still in effect; then it gives that level without a number. The page of one
   warning and the box in a post have all parts. They go on with the parts that are left and
   say "Ended" after the last one. What they say later is prepared with the page, up to a
   limit (`MOST_PREPARED`). A larger warning shows all its parts as always; without an answer,
   from its next start or end, a line above it says that the page can't tell what is in
   effect. The page counts from the site's time, because a phone's own can be wrong. It says
   that an end has passed only by the browser's steady clock. When only the phone's clock is
   past it (it was set forward, or the phone slept), the page says that it can't tell what is
   in effect, and keeps the warning with its level; the status then gives no number. After the start of a planned warning nothing says "later" or
   "not yet": the status is "Alerts unavailable", unless a warning at least as severe is in
   effect. Not covered: Green alerts and bulletins, which show their times, and the cards of
   the week on the homepage, which can still say "In effect until" a time that has passed.

## Static last-known-good snapshot (no origin needed)

After any CAP publish, update or cancel the worker (job `publish.last_known_good`,
`apps/api/fastapi/src/cap/publish/last_known_good.py`) rewrites two objects in object
storage: `alerts/last-known-good.json` and `alerts/last-known-good.html`. They hold
only active Public Actual alerts and no scripts or external assets. Skipped cleanly
when storage is not configured.

The bucket is private. To make the snapshot reachable while the API is down, an
owner decision is needed: expose only the `alerts/` prefix through the CDN base
(`STORAGE_PUBLIC_BASE_URL`, see `docs/env.md`) with a bucket or CDN rule that allows
that prefix and nothing else (never `wxwatch/`, `cap/` or `org/`). Then point a
Cloudflare Worker route or a fallback link at `<STORAGE_PUBLIC_BASE_URL>/alerts/last-known-good.html`.
Do not make the whole bucket public.
