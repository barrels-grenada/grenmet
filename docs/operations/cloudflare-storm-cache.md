# Cloudflare storm cache runbook (GMS public site)

**Status:** Active runbook. The rules are scripted in `scripts/production/cloudflare-cache-rules.py` and were applied with the other cache rules (see the [proxy runbook](cloudflare-proxy.md) status); differences between the live zone and the script are tracked in #2941. The outage copy has **no recorded drill** yet: until one passes, treat it as unproven  
**Owner:** Barrels Grenada engineering  
**Last updated:** 2026-12-27  

Goal: during a storm many people read the site at once without overloading the server.
During an outage satellite images stay readable, and nothing old about a warning looks
current. Free plan features only.

**Owner decision (2026-11-15):** during storms Cloudflare may cache public,
same-for-everyone weather feeds for about a minute (alerts, satellite), and
static assets longer; never anything signed-in, personal, or that changes data.
This resolves decision 2 of the [Cloudflare proxy runbook](cloudflare-proxy.md).

## How old a warning may be

The most time after a warning is published (new), replaced by an update (changed) or
cancelled. The three are the same everywhere, unless the table says otherwise. A warning
that starts or ends by its own time follows within the same seconds.

| Where | Normal use | Outage (the API, or the whole server, does not answer) |
| --- | --- | --- |
| Weather site, a page that is opened or reloaded | 15 s | API down: "can't be retrieved", never an old warning. Server down: no page |
| Weather site, a page that is open and visible | 35 s. A warning that came and went between two questions is in the open list of past warnings within 165 s | It keeps what it shows. After 45 to 70 s it says that it stopped updating, since when, and whether a warning on it has started or ended since |
| Weather site, a page in the background | asks nothing; it asks as soon as it is visible again | the same notice, once it is visible |
| Alert site (`apps/web/cap`), a page that is opened or reloaded | 15 s | API down: the last good answer, six hours old at most, marked as not live and with its time; parts that are over are left out. It can hold a cancelled warning or lack a newer one. Server down: no page |
| Alert site, a page that is open | It does not read itself again. After 5 minutes it says that it may be out of date | the same |
| All feeds: RSS, GeoJSON, map, CAP XML, `latest-active`, `alerts`, `past`, one alert; on every host | 15 s | an error, no old copy |

Tests: `apps/web/gms/src/components/warning-age.test.tsx` plays the rows of the weather
site through with the real reads and copies, also for warnings that are cancelled seconds
after publication. `apps/api/fastapi/tests/cap/test_public_cache_headers.py` publishes,
updates and cancels a warning, and reads every feed and its header. What Cloudflare does
with the headers is not tested.

## Rules for a kept copy

1. Copies of an answer about warnings live 15 seconds at most, all of them together.
2. No such copy is served during an outage. Each Cloudflare location keeps its own, so an
   old one could hold a cancelled warning or lack a newer one, and a program that reads
   it does not look at its date.
3. Nothing a signed-in person sees is kept or shared.

| Who keeps it | How long | Where |
| --- | --- | --- |
| API (Redis) | 5 s; publishing and cancelling drop it at once | `PUBLIC_FEED_TTL_SECONDS`, `src/cap/cache.py` |
| Cloudflare, feeds | 8 s, less after a slow read | `src/cap/edge_cache.py` |
| Weather site, for all its visitors | 8 s, good answers only | `apps/web/gms/src/lib/shared-read.ts` |

Each time counts from the start of the read. The two last ones are never behind each other,
so 5 + 8 seconds is the longest, with two left for the way. Tests fail when a sum passes 15. A warning that ends by time alone can stay for the same few
seconds. The first two rows are in `apps/api/fastapi`.

## What the origin sends

`stale-if-error` is the outage copy, used for pictures only. Cloudflare ignores it, and
`stale-while-revalidate`, when the same header holds `s-maxage`, `must-revalidate`,
`proxy-revalidate` or `no-cache`
([Cloudflare: revalidation](https://developers.cloudflare.com/cache/concepts/revalidation/#directives-that-disable-stale-while-revalidate)).
Until 24 December 2026 every header here had `s-maxage`, so there was no outage copy.
**Never add `s-maxage` to a header in this table.** With `max-age` alone the browser
follows the same time, counted from when Cloudflare got the copy (`Age`).

In the API rows the 8 is the most: the seconds that the read took are taken off, so 7 is usual.

| Host | Path (GET) | Cache-Control |
| --- | --- | --- |
| api | `/api/cap/rss.xml`, `/alerts.geojson`, `/active-map`, `/latest-active`, `/alerts`, `/past`, `/alerts/{identifier}`, `/{identifier}.xml` | `public, max-age=8, stale-if-error=0`: no outage copy. RSS (`description`, `lastBuildDate`) and GeoJSON (`generated_at`) say when they were written |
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
`/api/alerts/version` every 15 to 18 seconds while the page is visible. It reads the page
again

- when the warnings changed;
- once more, 14 seconds or more after the page was opened, another page was chosen or its
  warnings changed. The parts of a page can have copies of different ages. Without this, a
  warning cancelled seconds after its publication could stay: the version is then the same
  as before it;
- every two to two and a half minutes in any case.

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
