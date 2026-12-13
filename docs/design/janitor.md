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
- Two tabs at the bottom of the screen where a thumb lands: **Today** and **Me**.
  The tab bar sits above the phone's home indicator (safe-area inset).
- Contrast is the Plain brand's: ink on white, white on blue, never grey on grey.
- One screen at a time. Nothing needs a hover, a drag or a long press.

## Screens

1. **Sign in:** one "Sign in with Barrels" button; the email and code step happens at
   auth.barrels.gd (ADR-0086, #3751) and the cleaner comes back to Today. An account
   switcher for people with more than one work account comes later (#2925), so the
   screen keeps room above the button.
2. **Today:** the cleaner's shifts and areas for today (done, open, not yet), a "Clock in" button on each shift while its window is open (15 minutes before the start to 30 after the end), a button to scan an area label and one to report a problem. No shift says "No shift today"; it never shows sample shifts.
3. **Me:** name, email and Sign out, then "Coming to Me" listing clock-in, roster,
   leave, payslip (employees only) and notices. The shared Me tab in
   `packages/pwa-kit` (#2890) replaces that list; until then it is shown, never
   hidden.

## States

Loading, a failed resume with "Try again", an ended session back at sign-in
with the reason, and an offline banner ("No connection") above the screen.

## Storage

The session token and the not-secret fresh-sign-in flag in `localStorage`
(ADR-0086), the install hint's record (`pwa-kit.install.janitor`), the waiting
work queue and the queued clock-in punches (per person, no token), wiped on
sign-out. `sessionStorage` holds the sign-in attempt for the round trip only.
Waiting photos are blobs in IndexedDB. `apps/pwa/janitor/AGENTS.md` lists every key.
