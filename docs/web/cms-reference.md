# CMS reference

**Status:** Active reference  
**Owner:** Barrels Grenada engineering  
**Last updated:** 2027-01-01

How the CMS app works, moved unchanged out of `apps/web/cms/AGENTS.md` so agents load it only when they work on that area. The AGENTS.md file keeps the rules in short form and says which section to read. Paths without a folder are under `apps/web/cms/`. Keep this file current in the PR that changes the behaviour.

Last verified against the code: 2026-12-09.

Port **3006** (`docs/ports.md`), served by the DigitalOcean stack at `cms.barrels.gd` (staging `cms.staging.barrels.gd`); health `/api/health` (liveness) and `/api/ready` (reads the `stories` collection, 503 on failure). Payload CMS for GMS editorial content (GMS is the client; Barrels delivers). Weather operations stay in gaa-admin/FastAPI; this app never creates or publishes operational products.

**Boundary:** FastAPI owns real data on the GMS site (observations, forecasts, products, reports, datasets, imagery). The CMS holds only editorial / social content (stories, desk notices, Q&A, history, quizzes, facts, the forecaster's note). If a field is measured, issued or operational, it belongs in FastAPI ([ADR-0092](../adr/0092-cms-and-api-ownership.md)).

## Architecture

- **Never put a test file in `src/migrations/`**: Payload imports every file in that folder when it runs migrations, so a `*.test.ts` there crashes `pnpm db:migrate`. Migration tests live in `src/lib/`.
- Payload config: `src/payload.config.ts`. One bounded collection per GMS homepage section, built by `collections/editorial.ts` from shared parts in `src/fields/` (workflow + review hook, fixed slugs, cover, topics, links, SEO, social): `desk-updates` (From the Desk), `stories`, `questions` (Questions about the weather; optional science check), `discover` (On this day, quiz, Did you know, sky note; one `type` field shows that type's fields), `report-notes` (Latest reports: a write-up of one issued report) and `live-posts` (Weather now feed: the duty forecaster's note as kind `note`, a general update, or a YouTube/Facebook/SoundCloud link validated by `lib/media-links.ts`). **Related links are pasted, not picked**: `relatedLinksField` in `fields/common.ts` is a list of `url` + optional `title`/`category` + `isMain`. `lib/editorial-links.ts` reads each address with `recognizeLink` from `@barrelsgd/gms/link-recognition`: an issued product (`/weather/issued/<id>`), a warning (`/alerts/<identifier>`), another GMS page, or an outside link, and `validateRelatedLinks` (`fields/common.ts`) fills blank titles/categories from FastAPI (`lib/link-titles.ts`, 3 s timeout, plain-label fallback), allows one main link (never an outside link) and, for report write-ups, requires a main issued product. **Social sharing** (`socialField`) shows download buttons for the main link: a published warning's social image, PDF and map, fetched on click by the staff-only `GET /api/social-attachment?identifier=&kind=` (`lib/social-attachments.ts`, from the warning system on `AUTH_API_URL`; nothing is stored), plus an optional custom `image` upload (columns `social_image_id`). Forecasts and bulletins have no generated images yet. The old `linkedProduct` field and its picker are gone; its columns stay in the database (a migration copied each into a main related link). Never copy product figures into a CMS field. All of them sit in one admin group, **GMS Content**, in the weather site's top-to-bottom order (Live posts, Desk updates, Report write-ups, Stories, Questions, Discover, then the globals). The duty forecaster's note is a live post of kind `note`: signed (its author and publish time), expiring at the next 07/12/18 AST issue unless set, posted by `cms.weather-now.note` holders without the review step (`lib/duty-note.ts`, `collections/live-posts.ts`). Its CAP alert is a main related link. The public feed still answers `weatherNow.note` (with `alertUrl` for older GMS builds), built from those posts by `findWeatherNow`; `note` posts never appear in `livePosts`, so older GMS builds keep parsing. The old `weather-now` global is legacy: hidden, no access, and its table stays until the owner approves dropping it (its last note was copied by `20261029_030000_duty_note_to_live_posts`). Two globals are edited: `card-pictures` (below) and `homepage` (labelled "Hide homepage sections": only `hiddenSections`, the emergency switch, with the keys of `packages/gms/src/home-sections.ts`; wording and the News card choice are not editable, the feed sends the standard wording; slug kept so no table is renamed). The Stories collection is shown as **News** (homepage heading "Weather news") and the Discover collection as **Discover**. What leads a section is set on the posts: `leadOnHomepage` on Stories (one lead, enforced by a field check) and `featured` + `featuredOrder` on Questions (up to five), in `fields/homepage-placement.ts`, settable only with `cms.homepage.manage`. "Plan your week" (Explore today) is not edited in the CMS. A desk update also has a `format` (standard, audio, video or chart; audio and video need a `mediaUrl` checked by `lib/media-links.ts`) and an optional `authorRole` for the byline; the weather site credits its picture from the media item's `credit`. A desk update's `kind` is "About": the GMS product or service it covers (forecasts, tropical outlook, bulletins, CAP warnings, marine, aviation, climate, service notice, community, announcement); a story's `kind` is its topic; a live post's `kind` is the Weather now tab it belongs to (`note` is the duty forecaster's note; a general update sits beside it; Satellite, Radar, Wind or Seas as a note under that tab; or Video/Audio to play). There is no word filter: editors may write "warning", "watch" or "advisory" freely. Plus `media`, `users`. Slugs carry a collection prefix (`updates/`, `stories/`, `questions/`, `discover/`); GMS maps each to its own route (`/explore/updates`, `/explore/news`, `/explore/explained`, `/explore/quiz`) with `contentHref`/`questionHref` in `apps/web/gms/src/lib/cms.ts`.
- **Include in newsletter** (`includeInNewsletterField`, `fields/common.ts`; sidebar tick, publishers of the section only; on live posts only for kind `update`) feeds the daily digest. `GET /api/public/newsletter` (`lib/newsletter-feed.ts`) returns the ticked posts published in the last three days as `{"items": [{title, url, summary, includeInNewsletter, publishedAt}]}`, the shape FastAPI reads in `apps/api/fastapi/src/subscriptions/newsletter.py` (set FastAPI's `NEWSLETTER_POSTS_FEED_URL` to it). URLs are built from `GMS_SITE_URL` and the weather-site routes in `lib/gms-site.ts`, which a test pins to the GMS client's `ROUTES`. Without `GMS_SITE_URL` the feed answers 503 and the digest carries no posts.
- **Approve for social** (`socialField(publishKey)`: `social.approveForSocial`, publishers only) with publication fires `distributeForSocial` (`lib/social-distribution.ts`, in each editorial collection's `afterChange`). It sends only when the post is published, approved, a supported platform is chosen (Facebook, Instagram, WhatsApp Channel; X, YouTube and LinkedIn stay copy-and-paste), and `CMS_DISTRIBUTION_SECRET` and `GMS_SITE_URL` are set. The POST goes to `{AUTH_API_URL}/api/v1/content-distribution/internal/posts` with `X-CMS-Secret`. FastAPI keys each post `cms:<collection>:<slug>:<platform>`, so every save of an approved post sends the same body and a re-save cannot double-post. A failure is reported as `cms-social-distribution` and never blocks publishing. Each chosen platform gets its own request (one platform per body, so the key is per platform) with its own image: the desk post's per-platform picture (`facebookImage`, `instagramImage`, `whatsappImage`), else the general social image, else the cover (`imageSources` in `lib/social-distribution.ts`). The shared starting caption is not sent; each platform's own copy is. Desk posts also carry `basedOn` (the first product link, shown as "Based on the ..."); the page's sharing image is `socialImageUrl` (social image, then cover).
- **Desk pins** (`collections/desk-updates.ts`, `lib/public-feed.ts`). Only `cms.homepage.manage` holders can set `pinned` and the optional `pinUntil`. The picker uses Grenada time and Postgres stores the instant in UTC for both posts and versions. The feed sends only the computed `pinned` flag. A checked pin lasts until the chosen instant, or indefinitely if blank. The homepage query excludes ended pins before limiting the results to six. The post stays in the ordinary feed by publication date, subject to its publication window. Its picture stops taking precedence on the official card.
- Dedicated `gms_cms` database and role inside the shared Postgres (`pnpm cms:setup-db`, idempotent). Payload migrations live in `src/migrations/`; the runtime graph for CI migration checks is `packages/cms-migrations`.
- Identity is **FastAPI's**: sign-in is the ADR-0017 single sign-on hand-off (`src/app/auth/{start,callback,logout,logout-all}`, styled page `src/app/(auth)/signin`, secret `CMS_SSO_CLIENT_SECRET`, cookie `cms_session`; `logout` (`src/lib/request-guards.ts`) and `logout-all` (`signOutOfAllAppsResponse`, `@barrelsgd/auth`) refuse a POST whose Origin is missing or not this host, #4365; the callers are the same-origin forms in `components/logout-button.tsx` and on `/signin`, whose `logout-all` form names the signed-in person in `account`, so nobody else's sessions end); `src/proxy.ts` sends a signed-out `/admin` visit straight on to `/auth/start`, back to the same page. With a cookie, the proxy passes the editor path and query to the page. If the session has ended, the page sends them through `/signin` and the local return check. Only editor addresses are kept; `/signin` stops only after a failed hand-off or for a signed-in account the editor does not admit; a request that another site makes with the editor's session is refused (`isFromAnotherSite`), except for a top-level visit to an editor page, including the return from Google's sign-in. This exception never admits an API request. An unconfirmed Sign out clears the editor cookie and opens the warning on the sign-in site. `src/lib/fastapi-strategy.ts` + `fastapi-identity.ts` authenticate explicitly granted accounts through a CMS-scoped session. Access rules in `src/access.ts` use FastAPI permission keys: `PUBLISH_KEYS` (`cms.publish.<collection>`) per section, plus `cms.article.create`, `cms.article.edit.all`, `cms.article.manage`. New keys are declared in `apps/api/fastapi/src/auth/register.py` (the CMS keys sit there; `permissions.py` only collects the module manifests). Staff rules ask for a weather key (`isWeatherStaff`, `src/lib/permissions.ts`, which lists the keys; add a new weather key there), never only for a sign-in (#2929).
- Public feeds (anonymous, published only, no staff fields; shaped in `src/lib/public-feed.ts`): `GET /api/public/home` (every homepage part; each fails independently; `authorName` is the author's first and last name from the API's `shown_name`, or null when the saved value is not a first and last name (`src/lib/author-name.ts`); the saved field itself is staff-only and is never rewritten), `GET /api/public/articles?collection=&slug=`, `GET /api/public/questions?slug=&topic=` and `GET /api/public/quizzes?slug=` and `GET /api/public/newsletter` (ticked posts for the digest, above). Latest reports and imagery are FastAPI data (reports come from `/wxproducts/public/products`), never CMS fields. A signed-out request to a collection gets the posts that are public now, each with the fields listed in `READER_FIELDS` (`src/lib/reader-fields.ts`), and may filter only by those and sort only by the ones in `src/lib/reader-sort.ts`. A field that is not listed is for signed-in staff, so a new field stays with them until it is added to the list. Anything else a collection or global can do needs a signed-in user (`limitSignedOut`, `src/lib/signed-out.ts`, applied to the finished config in `src/payload.config.ts`). A feed reads with `feedRead()`, which adds the fields it shapes itself (body, author name, related posts, sharing picture, homepage and newsletter flags); send readers the shaped answer, never the post. Health: `/api/health`, `/api/ready`.
- **One rule for when a post is public:** `publicWhere` (`src/lib/publication-window.ts`): published, inside the optional show-from and take-off times (`publishAt`, `unpublishAt`), and inside the dates some posts have of their own (a live post's `expiresAt`, a sky note's first and last day). The feeds ask with it, and the collections' read rule (`readPosts` in `src/access.ts`) holds every signed-out request and every linked post to it. Change the rule there, never in a feed. The times are checked when a reader asks; there is no job runner, and Payload's `schedulePublish` is not used (it needs `versions.drafts`, which these collections do not enable). `GET /api/public/preview?token=` serves one draft for a signed token (`lib/preview-link.ts`: two hours, key derived from `PAYLOAD_SECRET`, `noindex`, `no-store`). `GMS_PREVIEW_URL` turns on the admin Preview button. The weather site's page at that address (`apps/web/gms/src/app/(pages)/preview`, `noindex`, `no-store`) reads the token through this endpoint and renders articles (desk updates, stories, report write-ups) with the published article's own body. Forged or expired tokens get the endpoint's 404; questions and live posts are not previewed on the site yet.
- Audit and checks: items in all three publications write `publication-log` records when their status, show-from time, take-off time or deletion changes what is public (clearing a take-off time still to come is not recorded; `lib/publication-log.ts`; each publication's editors read their own, nobody edits). Staff-only `GET /api/broken-links` (`lib/broken-links.ts`) lists related links whose product, warning or page is withdrawn or missing, using the same resolver the editor uses (`checkLink` in `lib/link-titles.ts`).

- **Card pictures** (global `card-pictures`, `globals/card-pictures.ts`; #1149): one picture, credit and optional show-from/show-until for each kind of homepage card (`CARD_PICTURE_KINDS` in `@barrelsgd/gms/card-pictures`: forecast, marine, outlook, climate bulletin, Plan your week). `cms.homepage.manage` sets them; a picture needs a credit and Alt text to be saved (`lib/card-pictures.ts`). The global is readable by signed-in staff only (that keeps the schedule private, not the files: weather media is public once uploaded); `/api/public/home` sends `cardPictures` with the ones showing now. Media edits follow the same rule as content edits (`lib/media-access.ts`), and the media list is for signed-in staff while weather and Signal files stay public. Saves of this global and of `homepage` write a `publication-log` record. The migration only adds its two tables, so until an editor adds a picture the feed sends `{}` and the site is unchanged.

Editor-facing guide for desk posts (plain language): `docs/operations/cms-editor-guide.md`. Keep it in step when these fields change.

## Rules

- **CMS admission:** only system administrators grant `none`/`writer`/`publisher` in GMS Admin Users, once for the weather content and once for Grenada Signal. Department and legacy Payload roles never grant access; CMS tokens must remain isolated from staff APIs.
- Env through `src/env.ts` only. New: `GMS_SITE_URL` (the weather site's public origin, for newsletter and social links) and `CMS_DISTRIBUTION_SECRET` (at least 32 characters, shared with FastAPI as `X-CMS-Secret`). Neither is written to any `.env` file by agents.
- `src/lib/zod-jitless.ts` stops Zod's eval probe under the CSP (#2163). Payload's migration loader loads this config without Sentry. Lib modules that the config imports must load `./report-error` lazily (as `lib/social-attachments.ts` and `lib/social-distribution.ts` do).
- After changing collections, run `generate:types` and `generate:importmap` and commit the generated `payload-types.ts` / import map. Commit them exactly as Payload writes them: Biome ignores both (`biome.jsonc`), so the dev server's rewrites never fail `check:ci`.
- Schema changes need a Payload migration. Additive migrations within the authorized task may proceed; ask first for destructive schema/data or breaking changes per root AGENTS.md. Older migrations were hand-written without snapshots; `20260929_210000_editorial_collections.json` is the current snapshot, so `db:generate` now diffs correctly. Verify a new migration on a scratch database before committing.
- Publication requires the section permission; authors edit only their own unpublished content. Keep `src/access.ts` tests in step with any change.

## Commands and tests

```bash
pnpm --filter @barrelsgd/web-cms seed:editorial        # starter questions etc. as Ready for review (idempotent; needs one CMS editor)
pnpm dev:web:cms                                   # host only; see README for DATABASE_URL/PAYLOAD_SECRET
pnpm --filter @barrelsgd/web-cms db:migrate        # also db:status, db:generate, db:adopt; pnpm cms:setup-db (root) makes the gms_cms database
pnpm --filter @barrelsgd/web-cms test              # unit
CMS_TEST_DATABASE_URL="$DATABASE_URL" pnpm --filter @barrelsgd/web-cms test   # + integration (isolated schema)
```

The editorial Postgres suite compares an already-read story with the stored-story query at the exact show-from and take-off times. It checks that the start is included and the end is excluded.

## Grenada Airports Authority news (#4986)

The site uses the feed when news is enabled and a CMS address is configured
for the [static build](../../apps/web/gaa/README.md#build-with-cms-news).
Otherwise it uses its own files. The CMS has a separate `gaa-news` collection
and tenant `gaa`. The publication list in `src/lib/permissions.ts` supplies the keys,
files and collection names for the tenant picker, media, locks and publication log.
Unrecognised collection names confer no access. GraphQL is disabled. There is no
GAA preview link. Deleting an account clears its mirrored keys and tenant list.

Barrels enables the `gaanews` entitlement for the organisation that owns the existing
`mbia` site. An owner with two-step sign-in grants the writer or publisher role to
another active member. Neither account-level CMS grants nor superuser status open
GAA. See [CMS access](../api/auth-reference.md) for the checks at sign-in and renewal.

The release switch `cms-gaa-news` defaults off even locally. An explicit enabled
row with the everyone audience opens the section. While off, admission gives no
GAA keys and the feed answers 404, including for invalid pages. If the switch cannot
be read the feed also answers 404. The CMS database migration adds the article and
version tables and a lock relation. Rolling back removes those tables and the relation.

`GET /api/public/gaa-news?page=1` returns `{ items, nextPage }` with 100 articles
per page, pages 1 through 99999, and null after the last page. A bad page gets 400
and a failed content read gets 503. Responses use `Cache-Control: no-store`.
Only published articles whose show-from time has arrived and whose take-off time
has yet to arrive appear. Either time may be empty. The newest real date comes
first, then undated articles. Ties use ascending record id.

| Item field | Value |
| --- | --- |
| `slug` | Address from the title, fixed after first publication even after takedown |
| `title`, `summary` | Plain text |
| `content` | Plain Markdown. Never compile this input as MDX |
| `publishedAt` | Real date as YYYY-MM-DD or null. Omit the field for null when applying the site's optional date schema |
| `cover` | Null or an object with `url`, `alt` and `credit`. Resolve the URL against the CMS origin |

GAA covers come from GAA media. A signed-out request for the file requires both
the switch and a published article in its window using it. GAA files cannot be
cached. Weather and Signal keep their public file policy.

## Grenada Signal

`signal-stories` and `signal-briefs` hold Signal's content: draft, ready for review,
published, with `cms.signal.write` and `cms.signal.publish`. A signed-out request
reads none of the collections, and signal.barrels.gd still builds from its own files.

`GET /api/public/signal?kind=stories|briefs&page=1` (`src/lib/signal-feed.ts`) gives
published items inside their show-from and take-off times, 100 to a page, as
`{ items, nextPage }` (`nextPage` is null on the last). Every item has `slug` (its
address on the site), `title`, `dek`, `bodyMarkdown`, `publishedAt` and `updatedAt`.
A story adds `section`, `byline`, `tags`, `sources` (`label`, `url`) and `picture`
(`url` on the CMS, `alt`, `credit`, `caption`, `sourceUrl` and `licence` with `label` and
`url`, the last four each null when not given; or null); a brief adds `date` (`YYYY-MM-DD`) and
`presenter`.

`bodyMarkdown` is for a plain Markdown renderer: `{` and `}` are not escaped, so it must
never be compiled as MDX. Pictures placed inside the body are left out. The feed does not
depend on the `cms-signal` switch: it gives whatever has been published.

The publication log records changes to what is public made by status, the show-from
time, the take-off time or deletion. Clearing a take-off time still to come leaves no
record. Signal's
publishers read Signal's records and weather editors the weather records.

A Signal item is always Signal's. A file added from a weather post or page is the
weather service's, and one added from a Signal item is Signal's; in the media
library the publication is the one picked. The picture fields of weather posts
and pages take only the weather service's files. Pictures placed inside body
text are not limited this way.

Every save checks every field. An item or picture saved earlier with a link or licence
that the CMS does not accept needs it corrected or cleared before any other change,
including taking the item down. The form names the field.

Import those files as drafts (sourced stories and briefs only, safe to repeat), in
`apps/web/cms`, after the person named has signed in to the CMS once:

```bash
SIGNAL_IMPORT_AS=<their email> CMS_MEDIA_DIR=<the CMS's media folder> node --env-file-if-exists=.env.local \
  node_modules/payload/bin.js run scripts/import-signal.ts
```

The import writes picture files as well as database records, so `CMS_MEDIA_DIR` must
be the media folder of the CMS that uses that database (`media` in `apps/web/cms` on a
developer's machine). The script refuses to start without the variable; it cannot
tell whether the folder is the right one.

On a server, run it once from the CMS migration image, which carries Signal's stories
and photos. The command takes the running CMS's settings, network and media volume,
and the migration image built from the same commit, so nothing has to be rendered or
copied. Use `grenmet-staging` for staging and `grenmet` for live. Do not run it while
a deploy is running.

```bash
cms=$(docker ps -q --filter label=com.docker.compose.project=grenmet-staging \
  --filter label=com.docker.compose.service=web-cms | head -n 1)
revision=$(docker inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$cms")
image=$(docker image ls --digests --filter "label=org.opencontainers.image.revision=$revision" \
  --format '{{.Repository}}@{{.Digest}}' | grep '/barrelsgd-web-cms-migrate@' | head -n 1)
if [ -z "$image" ]; then
  echo "No CMS migration image for the running CMS. Take its line from the last successful deploy's summary, or run that deploy again."
else
  docker run --rm --memory 512m --user 1001:1001 --volumes-from "$cms" --network "container:$cms" \
    --env-file <(docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$cms") \
    -e NODE_OPTIONS=--max-old-space-size=384 -e SIGNAL_IMPORT_AS=<their email> \
    "$image" node node_modules/payload/bin.js run scripts/import-signal.ts
fi
```

`--user 1001:1001` is the user the CMS runs as, which owns the media folder. The import
checks only that the person named has signed in to that CMS once. It does not check
their role, so name somebody who holds a Signal role; they become the author.

Nothing is published. To undo an import, delete in the CMS admin only the drafts the
run listed, and only the pictures that run added, keeping any that another item uses.
A run that stopped partway prints no list: delete only drafts whose address matches a
file in `apps/web/signal/content` and that were created during that run. Running the
import again brings back each file's text, not edits made since.

A Signal change does not rebuild the migration image, so it holds Signal's files as
they were at the last CMS build: compare the list the import prints with
`apps/web/signal/content`. Moving or removing those files breaks the next CMS image
build, not the change that moved them. When the stories are in live's CMS, remove the
Signal lines from `apps/web/cms/Dockerfile` and this command.

Each story brings the photo the site shows for its address, with its caption, source
and licence (`apps/web/signal/src/lib/story-images.ts`); a photo is added once. An item
is skipped only while its address exists: one already there gets no photo added, and
running the import again brings back a draft that was deleted.

## Related

`README.md` (setup and editorial workflow), `docs/portfolio/repository-delivery-map.md`.

