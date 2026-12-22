---
colors:
  primary: "#0b132b"
  primary-accent: "#0b63ee"
  background: "#ffffff"
  foreground: "#111827"
  muted-foreground: "#6b7280"
  border: "#d0d5dd"
  warning: "#ff9900"
  destructive: "#cc0033"
---

# Ops

The operations picture desk (`apps/web/ops`, `ops.barrels.gd/<org>`, ADR-0079
decision 4, #1887). A controller at a desk, on a wide screen, keeps it open all
shift. It is a GAA/GMS client surface, so it carries the GMS palette
(`packages/gms/src/styles/foundation.css`), the same calm, dense look as
`docs/design/gaa-admin.md`, and semantic tokens only: no value of its own.

## Who and where

A duty controller or a supervisor with the screen in the corner of their eye. So:

- The picture is read only: it follows the events. Below it sit two small forms for the duty manager, "Add a log entry" and "Open an incident"; each says plainly what happened (added, refused, or saved as a draft) and keeps what was typed on a failure.
- A warning is never missed: active met warnings sit in a full-width banner at the
  top, above every section, in the `destructive` tokens (severe) or `warning`
  tokens (the rest), with the title, the severity word and the time it was issued.
  Colour is never the only signal: the severity is written out.
- Calm when nothing is wrong: no banner, then "No active warnings".

## Shell

Every screen except the wall screen sits in the shared admin shell
(`@barrelsgd/admin-kit`, ADR-0068; `docs/web/admin-kit.md`): sidebar with Now,
Incidents and Ops log (the organisation list at `/`), top bar with the page
title, search, theme and layout controls, and the signed-in person with sign-out
at the foot of the sidebar. Colours stay the GMS palette.

## Screens

1. **Now (`/<org>`):** the warnings banner, then one card per other section (incidents, ops
   log; the aerodrome and wind shear warnings are the banner) with its open items, newest first.
   A section the organisation has not switched on says "Not switched on"; it is
   never shown as empty.
2. **Home (`/`):** sends a person with one organisation straight to its Now view,
   lists several, and says "No organisation yet" for none. Signed-out visitors go
   to sign-in (a Barrels account is required, no guest view).

3. **Wall screen (`/<org>?wall=1`):** the same picture for a screen on the wall,
   read at 3 m on 1080p: body text 30 px and up (`text-3xl`), titles larger, two
   columns, no forms, header or sign-out, hidden cursor, "Updated HH:MM" always
   shown. Escape or the "Exit wall screen" link returns to the desk view.

4. **Incidents (`/<org>/incidents`, `/<org>/incidents/<id>`):** a list filtered
   Open (default), Drafts, Closed, then one incident with its checklist and
   shared timeline. An open incident has two plain forms, "Record an action" and
   "Close the incident"; a refused close (a required checklist item still open)
   is worded in the notice, never silent. Same card, border and button tokens as
   the Now view; no wall variant.

5. **Ops log (`/<org>/log`, `/<org>/log/entries/<id>`):** one day's entries of a log,
   newest first, with a day picker, a search box and (for several logs) a log
   picker, all one plain GET form. An entry shows its updates and a form to add
   one. Same tokens as the incident screens; no wall variant.

6. **Shift handover (`/<org>/log/handovers`, `.../<id>`):** reached from the ops
   log. A form (shift start and end, note) and past handovers; one handover shows
   open items, items closed in the shift, an acknowledge button for someone else
   and a PDF download. Used on phones too: one column, 44 px controls.

7. **What I hear about (`/<org>/log/following`)** sits beside Shift handover on
   the log page. It keeps the chosen log and offers the same picker for several
   open logs. The daily summary shows the current choice in words. Categories
   sit under their parents, with “Covered by” naming the category already
   followed. Each has its own button. Plain forms return to the same log with
   a notice. The wall screen has no link or controls.

## States

The view re-reads the picture every 15 seconds. A failed refresh keeps the last
picture on screen and says "Could not refresh, showing the picture from
HH:MM" so a stale screen never passes for a live one. Loading, an ended session
(back to sign-in) and an organisation the person does not belong to ("not found")
are separate screens.
