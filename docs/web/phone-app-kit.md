# Phone app kit

**Status:** Active reference
**Owner:** Barrels frontend
**Last updated:** 2026-12-28

## Service workers

- `scripts/shell-worker.js`: the service worker of Bus, Parking, Salesbus and Shop
  Keeper. It keeps the page and its files so the app opens without internet, asks the
  network for the page first, and never holds an API answer. Run
  `node packages/pwa-kit/scripts/sync-shell-worker.mjs` to refresh the four copies (`src/lib/shell-worker.test.ts` compares them).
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

## Without internet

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
