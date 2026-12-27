# ADR-0072: Barrels ID and the Barrels apps

## Status

Accepted 4 December 2026 by the owner ("Accept ADR-0072"), after a revision
the same day that followed a research pass on how app ecosystems grew and
failed (Evidence, below). Amends ADR-0016 (a connected-app record sits beside
the access role), ADR-0057 (the account app's Apps page becomes "Your apps and
data") and ADR-0031 (domain manifests gain a personal-data entry). Leaves
ADR-0017, ADR-0033, ADR-0044, ADR-0061, ADR-0065 and ADR-0066 unchanged.
Amended 15 December 2026 by ADR-0075: analytics identity uses the Barrels user
ID, not a per-app identifier.

## Context

Owner direction, 4 December 2026: Barrels Grenada is an app company and an ICT
company. It makes a set of apps that people in Grenada use for everyday
things. barrels.gd is the homepage and the store. Some apps are alike
(Bookings, Events), some are not (weather, Shop Keeper, the Printix scanner).
People add and remove apps. The core is one Barrels ID that works in every
app.

Already decided by the owner: the store layout C on barrels.gd; the Plain
brand and the Bands mark; apps follow the device's light or dark setting; a
five-slot bottom bar on phones (Home, two app slots, Apps, You) and a rail on
tablets; account.barrels.gd keeps its Google-Account-style layout; phone apps
are PWAs; each business's data is private to it; GAA and GMS own their data
with Barrels as processor (ADR-0033 as amended).

Much of this exists in pieces: one account table and app-scoped sessions
(ADR-0016), single sign-on handoff (ADR-0017), the app registry
(`src/auth/apps.py`), Join and Leave (`/auth/account/apps`), organisation
entitlements (`org.organisation_app`), per-organisation app subscriptions
(ADR-0065), a shared catalogue and launcher (`packages/ui/src/lib/app-*.ts`),
the static store (`apps/web/barrels`) and the account app (ADR-0057).

## Evidence

### From this repository (facts, high confidence)

- Join grants the app's default role (`app.<key>.access`); Leave deletes it,
  ends the app's sessions and reports `still_has_access`. No date, source or
  consent is recorded (`src/auth/app_service.py`).
- App sign-in returns `SessionUserPublic` (`email`, `full_name`, `id`,
  `is_active`, `is_superuser`) to every app (`src/auth/schemas.py`).
- App tokens are accepted only on their own app's routes (ADR-0016 decision
  4).
- App details are split across `app-status.ts`, `app-catalogue.ts`,
  `app-launcher.ts`, `src/auth/apps.py` and `app_waitlist.py`, and the keys
  disagree in places (catalogue `shop-keeper`, registry `shopkeeper`).
  Notify-me lists are keyed by catalogue id.
- barrels.gd is static HTML on Cloudflare Pages with no session; cookies are
  host-only (ADR-0043 decision 4); browser-only apps sign in with their own
  emailed code (ADR-0061).
- Account deletion calls each area's erase function by hand from
  `auth/service.py`; there is no personal-data export.

### From app ecosystems that grew, and ones that stalled

Research on 4 December 2026 (sources at the end; numbers are the sources').

- Every ecosystem that worked started with one high-frequency product and
  added a second years later (WeChat messaging 2011, payments 2013, mini
  programs 2017; Grab taxis 2012, super app 2019; Kakao chat 2010, Kakao Pay
  2014). The second product spread through the first one's daily traffic,
  usually on a payment or identity rail that already existed. No case of a
  many-app launch succeeding was found. (Fact for the dates; the pattern is
  inference.)
- The anchors were messaging or payments and transport. In Grenada WhatsApp
  owns messaging, and the regional digital currency (DCash) closed in January
  2024 after a long outage and low take-up. (Fact.)
- Recurring failure causes: no daily habit; money products broken by
  regulation, trust or outages (Paytm Payments Bank, DCash, X Money delays,
  Facebook Credits); breadth before depth (Rappi's losses); asking people to
  leave an existing habit without a clear gain. (Inference from the cases.)
- Identity practice at the large platforms: Google lists connected apps on
  one page with "Remove access", and removal does not delete what the app
  holds. Apple gives each developer a stable identifier and shares name and
  email only on request, with a private relay address. WeChat moved in 2021
  from profile-by-default to identifier-by-default, profile on request. LINE
  shows scopes on a consent screen and gates email separately. (Fact.)
- Shared chrome at Google is a header account avatar and a small app
  switcher; each app keeps its own navigation. None of the large platforms
  reserves slots in every app's bottom bar. (Fact for Google; the comparison
  is inference.)
- PWAs: each origin is a separate install with its own storage. A page on one
  origin cannot install another origin's PWA (a cross-origin install API is
  experimental in Chromium only). Android shows an install prompt only after
  engagement; iOS web push works only for Home Screen web apps. (Fact, with
  the install API status unverified.)

## Options considered

1. **What "added" means.** (A) The role link is the record: no date, source
   or consent. (B) A connected-app record beside the role link, created
   implicitly on first sign-in, never required before use (chosen). (C) The
   record replaces the role as access: a breaking change to every access
   check. Rejected.
2. **What an app may read.** (A) Everything, for every app (today). (B) A
   fixed menu with consent on first use. (C) An opaque per-app identifier and
   display name by default, every other field asked for when first needed and
   withdrawable on its own (chosen, following Apple, WeChat and LINE).
3. **Personal and business apps.** (A) Separate listings. (B) One listing per
   app with one button per audience (chosen).
4. **Catalogue source of truth.** (A) An API serves it. (B) One TypeScript
   catalogue plus the Python registry, joined by a parity guardrail (chosen;
   the existing pattern). (C) A shared JSON file.
5. **Shared chrome across apps.** (A) A shell app or mini-app runtime:
   rejected by the evidence (WeChat waited six years and had a billion users).
   (B) A thin five-slot bar in every app. (C) A header account avatar plus an
   Apps sheet, each app keeping its own bottom bar (what Google does).
   (D) B for consumer apps and C for business apps (chosen by the owner).
6. **What barrels.gd leads with.** (A) The store first. (B) The most
   frequent public content first (weather and alerts), with the apps directly
   under it (chosen by the owner, with the data condition in Owner
   decisions).

## Decision

### 1. A connected-app record, not a gate

- New table `auth.app_connection`: `id`, `user_id`, `app_key`, `connected_at`,
  `removed_at` (null while connected), `source` (`sign_in`, `store`,
  `invite`, `account`, `backfill`), plus the consent rows in decision 2. One
  open row per person and app (partial unique index); old rows stay as
  history. Additive migration; existing default-role links backfilled with
  `source=backfill`.
- The record is created implicitly the first time a person signs in to an
  app or accepts its consent. Nobody has to "install" anything before using
  an app. "Connected" here never means a PWA home-screen install, which
  Barrels cannot observe.
- Access does not change: it is still `app.<key>.access` through roles.
  Connecting writes the record and the default role link in one transaction;
  removing does the reverse.
- The account app connects automatically (`source=account`). Accepting an
  organisation invitation connects that organisation's apps (`source=invite`).
  Staff apps are not connections: they show because of access and cannot be
  removed by the person.
- Remove ends every session for that app and withdraws all its field grants,
  so the app can no longer refresh a token or read the profile. If access
  still comes from an organisation role, the page says so.
- Re-connecting writes a new row; earlier field grants are not restored.

### 2. What an app may read: identifier by default, fields on request

- By default an app receives an opaque identifier for the person and a
  display name. The identifier is stable for that app.
- Every other field (`email` with `email_verified`, `photo`, `phone`) is
  asked for by the app at the moment it needs it, on a plain consent screen
  naming the app and the field. Each grant is recorded
  (`auth.app_field_grant`: connection, field, granted_at, withdrawn_at) and
  can be withdrawn on its own from the account app.
- Each app declares the fields it may ever ask for in
  `AppDefinition.profile_fields`; asking for an undeclared field fails.
- Self-service apps no longer receive `is_superuser`. Staff apps keep their
  current projection.
- No app reads another app's data through the ID; the shelf route (decision
  5) returns app keys only, to first-party apps only.
- No national identity claims: no identity checks, no verified legal name,
  no national ID number.

### 3. Personal apps and business apps

- Every catalogue entry lists `audiences` (`personal`, `business`, `staff`).
  The store shows one listing per app with one button per audience: "Open"
  for personal; "Put your business on <app>" for business, which goes to that
  app's business sign-up (Bookings: ADR-0066). Staff apps are never listed.
- Personal use is free. Paid plans attach to organisations only.

### 4. One catalogue

- `packages/ui/src/lib/app-catalogue.ts` is the one catalogue for display
  and store data: `id`, `name`, `summary`, `category`, `status` (`live`,
  `soon`, `hidden`), `audiences`, `install` (`open`, `pwa`), `url`, `authKey`
  (the `src/auth/apps.py` key), `publisher` (`barrels` only).
- Catalogue ids are never renamed (notify-me lists depend on them); `authKey`
  maps them to registry keys. A guardrail extending
  `scripts/guardrails/app-waitlist-parity.test.mjs` fails on any mismatch.
- The store links to each app's own origin. Where an app is a PWA, its own
  page explains how to add it to the Home Screen on each platform; the store
  does not promise to install another origin's app.
- Publishing is Barrels only, through a reviewed pull request.

### 5. Shared chrome

- Two forms of one thin component in `packages/ui` (pwa-kit stays
  brand-neutral): the five-slot bottom bar and tablet rail for consumer apps,
  and a header account avatar with an Apps sheet for business apps (Owner
  decision 1). Both are plain links, data passed in by
  the host app, no shell, no iframe host, no mini-app runtime. Each app stays
  a separate deploy on its own host with its own session and content security
  policy.
- It always offers: the person's Barrels ID (account.barrels.gd) and an Apps
  sheet listing the person's connected apps plus "More Barrels apps"
  (barrels.gd).
- Shelf data comes from `GET /api/v1/auth/apps/{app}/me/apps` (zone `me`),
  accepted with that app's own token, returning connected and accessible app
  keys only.

### 6. Your apps and data

- account.barrels.gd/apps becomes "Your apps and data": for each connected
  app, when and how it was connected, which fields it was granted (each
  withdrawable), what it holds about you as kinds and counts, and Remove.
- Each domain provides this through its ADR-0031 manifest: an optional
  `personal_data` entry naming a summary function and an optional erase
  function. Account deletion calls the registered erase functions instead of
  the hand-written list in `auth/service.py`, one domain at a time.
- Erase means: remove the person's identity link and personal fields. Records
  that belong to a business (a salon's booking history, a shop's sales, a
  credit book) stay with that business, anonymised. Each app's line on the
  page says what erase does there. GAA and GMS data stays theirs; their apps
  route erasure requests to the controller.
- Export is a later slice: one background job and an emailed download.

> **Note, 23 December 2026 (#2921, #2732).** Built as a direct download, not a job.
> `Domain.personal_data` names `async (session, person) -> list[Section]` in the
> domain's own `personal_data.py`; `src/auth/personal_export.py` asks each domain in
> manifest order and answers `POST /auth/users/me/export` with the file (`json` or
> `html`) in the same response. No copy is stored, so there is no archive to protect,
> expire or delete, and no link or mail that could carry the file to someone else; the
> download needs a recent sign-in and is limited to five in 24 hours per account. The
> summary this section speaks of is just the number of rows per section, still to come.

### 7. WhatsApp first, phone number welcome

- Every app's shareable things (booking confirmations, tickets, receipts,
  reminders, store links) work as plain links that open in the phone's
  browser without installing anything, and are easy to send on WhatsApp.
- Sign-in by phone number is a planned option beside email (a separate
  decision with its own cost and abuse review).

### 8. A frequency gate for new apps

- A new app is listed as `live` in the store only after it has a named
  daily or weekly user group and a measure of repeat use. Apps keep `soon`
  with Notify me until then. Launching many low-frequency apps at once is
  what the failed ecosystems did.

### 9. What an app needs to join the store

- Signs in through Barrels ID and declares its fields; no other sign-in.
- Has a catalogue entry and passes the parity guardrail.
- Uses the shared chrome from decision 5.
- Follows the device theme with its own lane tokens, dark tested.
- Has a `personal_data` manifest entry and a privacy-page line.
- Has a health endpoint, a monitor and a host on the Cloudflare allowlist.
- Shares links that open without an install.
- Meets the frequency gate (decision 8) before it is `live`.

### 10. What this ADR does not do

- No stored-value wallet, no payments between people. A saved payment
  method or receipts service on licensed rails may come later, by its own
  ADR.
- No mini-app runtime, no shell app.
- No outside developer publishing, no public scopes.
- No national identity claims.
- No change to access checks, organisation subscriptions or data ownership.

## Consequences

- Easier: one page to see and remove every app; store, launcher and sign-in
  agree through one guardrail; apps learn only what they ask for; a short
  checklist for every new app; account deletion no longer depends on a
  hand-written list.
- Harder: every connect and remove writes two things in one transaction;
  each extra field needs a consent screen; the shared chrome must stay thin.
- Forbidden: reading undeclared or ungranted fields; any app reading another
  app's data; listing staff apps; renaming catalogue ids with notify lists;
  marking an app `live` before the frequency gate.
- Until browser-only sign-in with PKCE ships (a later amendment to
  ADR-0017), the barrels.gd "Your apps" shelf links to the account app.
- Printix takes the shared chrome only after the 26 December event.

## Build order

1. Record connected apps beside the access role (lane 5, high risk).
2. Make the catalogue the one source for store and launcher (lane 5).
3. Identifier by default and per-field consent (lane 5, high risk, security
   review).
4. The my-apps shelf route for first-party app tokens (lane 5, high risk).
5. The shared chrome, in the form the owner chooses, used first in account
   (lane 5).
6. Your apps and data in the account app (lane 5, high risk).
7. Audiences and the "Your apps" link in the barrels.gd store (lane 5).
8. Bookings (lane 2) and Events (lane 3) adopt the shared chrome.
9. Browser-only sign-in with a code and PKCE (lane 4, high risk).
10. A CI check of every store app against the joining checklist (lane 1).

## Owner decisions (4 December 2026)

1. Shared chrome is mixed. Consumer apps (Bookings, Events, weather) keep the
   five-slot bottom bar (Home, two app slots, Apps, You). Business apps (the
   Shop Keeper till, Bookings Studio) get a header account avatar and an Apps
   sheet, and keep their whole bottom bar for their own tasks. Both forms are
   built from the same thin component in `packages/ui`.
2. barrels.gd leads with today's weather and any alert, with the person's
   apps and the store directly below. Condition: the weather shown must
   respect ADR-0033. GMS products are GAA's; barrels.gd shows them only as
   the public products GMS already publishes, with attribution and a link to
   the GMS site. GAA/GMS agreed to that use on 17 Dec 2026 (owner, on behalf
   of GMS; #2552), so barrels.gd now shows the GMS public forecast and active
   warnings, labelled "Forecast by the Grenada Meteorological Service" with a
   link to the GMS site. If GMS data cannot be read, the card says so and links
   to the GMS site; it never substitutes another source.

Still open, with recommended defaults applied unless the owner changes them:
removing an app keeps data and offers erase per decision 6; the account
app's appearance choice stays as an override of the device setting; export
comes after summary and erase.

## Sources

- WeChat red envelopes: https://en.wikipedia.org/wiki/WeChat_red_envelope ;
  https://www.chinadaily.com.cn/a/201603/18/WS5a2b73dca310eefe3e9a043e.html
- Alipay: https://technode.com/2014/12/08/alipays-ten-years-from-payment-service-to-online-finance-pioneer/
- Grab: https://reference.nlb.gov.sg/launch/stories/grab/
- Gojek: https://www.gojek.com/about
- Kakao: https://www.kakaocorp.com/page/detail/4933?lang=ENG
- Zalo: https://digitalinasia.com/zalopay-explained/
- X Money: https://news.bloomberglaw.com/crypto/musk-starts-expanding-x-payments-to-more-users-after-delay
- PayPal: https://www.axios.com/pro/fintech-deals/2022/08/03/a-dent-in-paypals-superapp-ambitions
- Facebook Credits: https://developers.facebook.com/blog/post/2013/06/05/local-currency-payments-breaking-change/
- Paytm: https://www.rbi.org.in/scripts/FS_PressRelease.aspx?prid=57224
- Rappi: https://www.axios.com/2020/01/09/layoffs-rappi-softbank-food-delivery
- DCash: https://www.kansascityfed.org/research/payments-system-research-briefings/observations-from-the-retail-cbdcs-of-the-caribbean ;
  https://www.eccb-centralbank.org/blogs/dcash-towards-a-digitally-inclusive-future
- Western super-app analysis: https://www.forrester.com/blogs/the-super-app-window-has-closed/
- Google connected apps: https://support.google.com/accounts/answer/13533235
- Sign in with Apple: https://support.apple.com/en-us/102571
- WeChat user profile change: https://developers.weixin.qq.com/miniprogram/en/dev/framework/open-ability/userProfile.html
- LINE Login: https://developers.line.biz/en/docs/line-login/integrate-line-login/
- PWA install criteria: https://web.dev/articles/install-criteria
