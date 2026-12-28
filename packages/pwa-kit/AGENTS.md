# @barrelsgd/pwa-kit — agent context

The shared base for every phone app in `apps/pwa/*` (owner decision, November
2026: all mobile apps are installable React web apps, not native or React
Native apps, and no app-store listing for now). Built on it today: the events
scanner (`apps/pwa/printix`), Shop Keeper, Salesbus and Janitor; planned apps
include GMS Weather, Bus, Parking, Taxi and Traveler.

## What is here

- `src/lib/`
  - `feedback.ts`: success and failure sounds (Web Audio, unlocked by a tap)
    and vibration where the phone allows it (not iPhone).
  - `wake-lock.ts`: keeps the screen on while the app is in use.
  - `install.ts`, `install-state.ts`, `install-prompt.ts`: which install
    advice a phone gets, when the hint may show, and Chrome's held prompt
    (see "Install hint" below).
  - `barcode-reader.ts`, `zxing-library.ts`: the phone's own barcode reader
    where it reads every wanted format (Android), otherwise the bundled
    WebAssembly reader (iPhone).
  - `camera-problem.ts`, `scan-value.ts`: camera errors in plain words, and a
    read value with invisible characters removed.
  - `report-error.ts`: a `pwa:error` window event with the area and the
    error's class name only. Apps re-export it from their own
    `src/lib/report-error.ts`.
  - `client-error-intake.ts`: sends those errors (and uncaught and unhandled ones) as codes to the API intake (#1703); queue and rules in its header.
- `src/components/`
  - `install-hint.tsx`: the offer to install, shown only after the app has
    been useful (see "Install hint" below).
  - `sheet.tsx`: the draggable bottom sheet (Vaul). Contents are created
    afresh on each opening.
  - `barcode-camera.tsx`: viewfinder, torch, camera switch and the decode
    loop. It reports cleaned reads and never decides what they mean. Words
    come from the app (`text`), with neutral defaults. `screen` makes it fill
    the screen, start by itself and put the light button on top (Janitor); keep `formats` one constant array.
  - `shared-phone.tsx`: what a new sign-in or a sign-out deletes. A press
    hands the host exactly the work it counted (`useCounted`).
  - `me-tab.tsx`, with `lib/punch-outbox.ts` and `lib/punch-location.ts`: the
    shared Me tab (ADR-0079 decision 2, #2890). The host passes loaders that call
    `@barrelsgd/api-client`; a section with no loader says "Not available yet";
    contractor workers get no payslip section. The outbox is per person (`ownerId`); the host makes one per sign-in and MUST call `outbox.clear()`, stop it (the function `start()` returned) and call `clearAllPunchOutboxes()` on sign-out: the last reaches localStorage only, not a queue held in memory after a storage failure. Queued punches expire (12 h pending, 24 h refused). Punches go through an offline outbox
    (idempotency key, device time, accuracy; replayed on `online`, sent once). `MeTab` takes `clock` (default `true`; `false` hides clock-in for a host whose people cannot clock in through it) and `notices` (default `true`; `false` leaves Notices out: `GET /notifications` refuses app tokens). `useOutboxReplay(outbox)` (same file) starts replay above the tabs so a punch queued offline still sends after the person leaves the Me tab; it is safe next to the Me tab's own replay (the outbox counts starts).
- `lib/sign-in-client.ts`: framework-free sign-in through auth.barrels.gd with PKCE (ADR-0086, #3611): `createChallenge`, `startSignIn`, `readCallback` (state check, one use), `redeemCode`. With a session stored (`signedIn`), a return this window did not start is ignored. An app whose session is in `localStorage` reads with `readSignIn` and calls `signInFinished` on every outcome.
- `lib/side-call.ts`: `sideCall(session, run)` for a call that only fills part of a
  screen (every Me loader). A 401 renews the session once; if the route still refuses,
  only that section fails. A refused renewal still ends the session. Never use the session's
  own `call` there: its second 401 signs the person out.
- `lib/owner-call.ts`: work that waited goes out only as the person who made it. Wrap the
  outbox's `send` in `ownedSender(session, send, refusal?)` and make every call through the
  `SessionCaller` it gives `send` (never the session itself): the owner is checked before the
  job, before each call and again after a token renewal. `callerFor(session, ownerId)` does the
  same for a screen's own calls. `refusal()` must not read as a 401 to the app's session. The session needs `call` and `person()`. Used by Janitor.
- `lib/work-outbox.ts`: an offline job queue (ADR-0079 offline amendment) for
  staff work other than punches: ordered, one run at a time (`lockName`: over all windows), stops at the first job
  that cannot be decided, `retry` may carry a new payload (a job remembers a finished
  step) and `retryAfterMs`; `skip` leaves a job for the next run without holding the jobs behind it (a photo), and may carry `retryAfterMs`: the started outbox then runs again after that wait (clamped to 1 s to 1 h, earliest ask wins, cancelled on `clear()` or when the last `start()` stops); after `clear()` (deletes the queue) or `close()` (keeps it) `isClosed()` is true and a late `enqueue` writes nothing; refused jobs stay until dismissed, expiry 12 h pending and 24 h refused. The
  host injects `send` and a store (`webStorageWorkStore`, per person; the host picks session or local storage) and calls
  `clear()` on sign-out. Used by Janitor (`apps/pwa/janitor`).
- `lib/scan-engine.ts`, `scan-token.ts`, `scan-queue.ts`: the shared scan decision (ADR-0076 amendment 2, #4001). `createScanEngine` turns a camera read into a typed result (valid, already-seen, wrong-job, unknown, queue-full) using on-device HMAC token checks (`createTokenVerifier`, no network) and a per-job queue in web storage that survives reload. Results hold the ticket code and times only; never log them. The host supplies a per-job verification key, never the application secret. `apps/pwa/printix` has not moved onto it yet (live gate 26 Dec). On sign-out call `clear()` on every job queue the host made (one per job, not only the open one) so a shared phone keeps no one else's scans; the queue re-reads storage before each change so two tabs do not drop each other's scans, but that sync is best effort: a tab whose last write failed (`unsaved`) keeps its memory and can write it back over another tab's `clear()`. `tagBytes` must be 8 to 32 (matches the API); `createTokenVerifier` throws a `RangeError` at construction on a bad format, so build it where a throw is handled; `signScanToken` is async and rejects with the same error when called.
- `src/styles/base.css`: the colour names below, body defaults and the
  `.pwa-screen` fade for a screen that replaces another.
- `scripts/copy-zxing-wasm.mjs` (bin `pwa-kit-copy-zxing`): copies the barcode
  reader's WebAssembly file into the calling app's `public/zxing/`. An app that
  scans runs it before its dev server and build.
- `scripts/pages-headers.mjs` (bin `pwa-kit-pages-headers`): the last build step of
  a Next.js app on Cloudflare Pages. It writes the build's `NEXT_PUBLIC_API_URL`
  into `connect-src` of `out/_headers`, and on Pages refuses a build with no API or
  with the wrong one for its branch. Tests: `scripts/pages-headers.test.mjs`
  (`node --test`, part of this package's `test`). Printix (Vite) keeps its own
  `src/headers/csp-headers.ts`.
- `scripts/shell-worker.js`: the service worker of Bus, Parking, Salesbus and Shop
  Keeper. It keeps the page and its files so the app opens without internet, asks the
  network for the page first, and never holds an API answer. Change it here and copy
  it to each app's `public/sw.js` (`src/lib/shell-worker.test.ts` compares them).
- `scripts/build-service-worker.mjs` (bin `pwa-kit-service-worker`, Janitor only,
  #2584): writes `out/sw.js`, which keeps the listed public shell files only,
  never API answers, sign-in returns or queued work. Janitor registers it; it also serves the label
  pages (`/a/<label>`), which the shared worker does not.

## The top line, the tabs and two columns

- `components/app-top.tsx` (`AppTop`): the line below, with the notice or the sign-out question
  that must be read under it. This is the one an app uses.
- `components/app-bar.tsx` (`AppBar`): one line with the business, the main screens and the
  account button, which opens a sheet with who is signed in and Sign out. The tabs are one
  `<nav>`: at the foot on a phone, in the line from 768 px. The page leaves room for them on a
  phone. `wait` says why nobody may leave now, and switches both ways out off. Shop Keeper and
  Salesbus use it; Parking has `AccountBar`, which says the same without tabs.
- `lib/use-wide.ts` (`useWide`): true from 768 px. Only for a part that is a different thing on a
  phone; everything else changes with `md:` classes. Without `matchMedia` it is the phone.
- `components/icons.tsx` (`Icon`): the few line icons of these parts. Always decoration.
- `Sheet` takes `closeButton` for a sheet without a Cancel of its own.

## Without internet, and the phone's Back

- `components/offline-shell.tsx` registers `/sw.js` (in the root layout, production
  builds only). `components/no-connection.tsx`: `NoConnection` is the whole screen when
  there is nothing true to show; it shows nothing read earlier and tries again when the
  internet is back. `OfflineNotice` stands above a screen that was read before. Never
  show an earlier answer without it.
- `lib/draft.ts`: what a person typed and has not sent, through a restart. Per person
  and form in `localStorage`, 12 hours, never sent by itself. The app must sweep on
  opening (`sweepDrafts`), count drafts in its sign-out question (`draftWork`) and delete
  them at sign-out. A draft holding a price or a version is checked against the server's
  before it is used. Not for work that must be sent: that is `work-outbox.ts`.
- `lib/back-step.ts` (`useBackStep(open, onBack)`): one call for each screen, sheet or
  tab that Back should close. Nothing else in an app touches the history, except the
  sign-in return, which only replaces its own entry. The kit's `Sheet` has its step.

## Install hint

Owner decision, 4 Dec 2026 (#2585): apps offer installing only after a moment
of value, never on first load and never blocking.

- The app calls `markInstallValue(appId)` at its moment (first sale, first
  admitted ticket) and renders `<InstallHint appId title benefit />` in the
  page, below the screen's main action. `afterVisits={3}` adds "from the
  third visit" for an app with no such moment (openings within
  `INSTALL_VISIT_GAP_MINUTES`, 30, are one visit).
- `fromFirstLoad` shows it with no moment of value. Only for an app whose
  one safe place to offer installing is before it is set up (the Printix
  scanner's pairing screen). Every other app leaves it out; the default
  never shows on a first load.
- "Not now" snoozes: `INSTALL_FIRST_SNOOZE_DAYS` (14) the first time,
  `INSTALL_REPEAT_SNOOZE_DAYS` (90) every time after. Cancel in Chrome's own
  prompt counts as a "Not now". A snooze with more than 90 days plus
  `INSTALL_CLOCK_MARGIN_DAYS` (7) left was set under a wrong clock and
  counts as over; inside that it is kept. A "Not now" in another tab hides
  the hint here too (`storage` event).
- State is one `localStorage` key per app, `pwa-kit.install.<appId>`: a yes
  or no, two counts and two times, nothing personal. Every read and write is
  in try/catch. A browser that refuses storage never sees the hint (it could
  not remember a "Not now").
- Chrome (Android, desktop): one Install button on the held
  `beforeinstallprompt` event, used once. `install-prompt.ts` listens from
  first import because the event fires long before the hint may show. No
  event, no hint. iPhone and iPad: the two steps with pictures. Installed
  (`display-mode: standalone` or `navigator.standalone`): nothing.
- It is a labelled region in the page: no overlay, no focus trap, no fixed
  position. It never takes focus; when it closes with the focus on one of
  its buttons, the focus goes to the nearest shown control before it, if
  there is one.
  Tests control `Date` only; no timers or sleeps.

## Colours

Shared parts style themselves only with these Tailwind colours, which each app
sets in its own `@theme`: `pwa-background`, `pwa-surface`, `pwa-rule`,
`pwa-text`, `pwa-muted`, `pwa-accent`, `pwa-on-accent`, `pwa-bad`,
`pwa-on-bad`. Add a name only when a shared part needs it, give it a default in
`base.css`, and set it in every app. Never use `--gm-*` tokens or a brand
colour here. An app's stylesheet imports, in order: `tailwindcss`,
`@barrelsgd/ui/styles/app-feel` (touch behaviour), then
`@barrelsgd/pwa-kit/styles/base`.

## Rules

- Brand-neutral: no Barrels, GAA, GMS or client names, marks or words. Words a
  user reads come from the app, with neutral defaults.
- Static-export friendly: browser code only, no server actions, no
  `process.env`, no API client. Backend logic belongs in FastAPI.
- Every change reaches every phone app. Run this package's tests and the tests
  of each app in `apps/pwa` (`pnpm exec turbo run test --filter="./apps/pwa/*"`).
  The Printix scanner works a live gate on 26 December 2026: keep its
  behaviour unchanged unless that is the task.
- New dependencies follow the root rules (catalog only). Owner-approved for
  the offline work: Dexie (phone storage, used by apps/pwa/printix) and Serwist (service
  worker, not yet added).
- Never send a secret, a scanned value or an error message to `reportError`.
- Tests: `pnpm --filter @barrelsgd/pwa-kit test` (Vitest, jsdom per file).

## New apps

`pnpm new:pwa <name> --port <port> --title "<App name>"` (options in
`scripts/pwa/new-app.mjs`: `--short`, `--accent`, `--site`, `--scanner`,
`--public`) creates `apps/pwa/<name>` on this kit and registers it in the root
dev scripts, every web Dockerfile, the dev container volumes, `docs/ports.md`
and the root `AGENTS.md` map (name only: that file is at the Codex byte
budget, and it makes the pull request owner-merged). Pick a port by category in `docs/ports.md` (3030–3059 Barrels
products, 3060–3089 client-dedicated apps); a Reserved row on that port is taken over. Then run
`pnpm install` and `pnpm dev:pwa:<name>`.
Before a PWA goes live on a `*.barrels.gd` host (Pages included), add the
host and its staging host to the Cloudflare "Unbuilt and unknown hosts"
redirect allowlist, or it redirects to the homepage (`docs/deployment.md`).
