---
colors:
  white: "#ffffff"
  ink: "#111111"
  surface: "#f4f4f4"
  rule: "#d6d6d6"
  muted: "#55595f"
  blue: "#0a66ff"
  stop: "#b42318"
  dark-background: "#0e0e0f"
  dark-blue: "#4d8dff"
---

# Janitor

The cleaners' phone app (ADR-0079 decision 2, `apps/pwa/janitor`,
`janitor.barrels.gd/<org>`). A cleaner signs in with a work account, sees the
zone and shift for today, and later scans area codes with photo proof and
reports problems (#2893). It is a Barrels product any cleaning organisation can
use (its first customer is a janitorial contractor that serves several client
sites), so it uses the Barrels **Plain** brand, the same palette and type as
Salesbus (`docs/design/salesbus.md`), set once in
`apps/pwa/janitor/src/styles/app.css`. No client marks, no `--gm-*`.

## Who and where

A cleaner on shift, often walking, sometimes in gloves, in corridors and
washrooms with poor signal. So:

- The main controls are 56 px tall (44 px is the floor), one action per row.
- Three tabs at the bottom of the screen where a thumb lands: **Today**, **Reports**
  and **Me**. The tab bar sits above the phone's home indicator (safe-area inset).
  A screen's main button stands on the tabs and never scrolls away.
- The camera, the area and a report take the whole phone: the tabs step aside, and
  the way back names where it goes ("Today", "Washroom 2").
- Text is 16 px or more. An icon never stands alone; words say the same.
- Contrast is the Plain brand's: ink on white, white on blue, never grey on grey.
- One screen at a time. Nothing needs a hover, a drag or a long press.

## Screens

1. **Sign in:** one "Sign in with Barrels" button; the email and code step happens at
   auth.barrels.gd (ADR-0086, #3751) and the cleaner comes back to Today. An account
   switcher for people with more than one work account comes later (#2925), so the
   screen keeps room above the button.
2. **Today:** how many areas are done, a "Clock in" button while its window is open
   (15 minutes before the start to 30 after the end), "Go here next" with one area (or
   the area the cleaner is in), the other areas, and the finished ones folded behind
   their number. "Scan the label" is always in reach. No shift says "No shift today";
   it never shows sample shifts. The area that is due first comes first, with "By
   11:00 am"; a finished area comes back as "Go here again" when its next round is
   due. Late and missed are never shown, and no time without the server's.
3. **Scan:** the camera as big as the screen, the light button on top, the next area
   named under it. A refused camera gives the reason, a retry and the way by hand (the
   phone's own camera opens the label's link). An old label says so.
4. **Area:** one screen after a scan: since when, take a photo, something is wrong
   here, and "Done here" as wide as the phone.
5. **Report a problem:** the area is known from the scan (from Reports it is asked
   first). Seven big tiles, a photo, words only if wanted. A report is kept on the
   phone when it cannot be sent now and goes later with the time it was made.
6. **Reports:** not sorted first, with those still waiting to send, then sorted ones
   with their time.
7. **Me:** name, email, the shared Me tab (`packages/pwa-kit`, #2890) and Sign out.

## States

Loading, a failed resume with "Try again", an ended session back at sign-in
with the reason, a "No connection" page when the app is opened without internet, and
an offline banner above a screen that was already open.

## Storage

The session token and the not-secret fresh-sign-in flag in `localStorage`
(ADR-0086), the install hint's record (`pwa-kit.install.janitor`), the waiting
work queue and the queued clock-in punches (per person, no token). A
press deletes only the work it has counted on the screen. Work that waited 12 hours is
deleted when the app is opened, and its owner reads what was not sent until they
press OK: a note of the kind, area and time stays under their id for up to 7 days. `sessionStorage` holds the sign-in attempt for the round trip only.
Waiting photos are blobs in IndexedDB. `apps/pwa/janitor/AGENTS.md` lists every key.
