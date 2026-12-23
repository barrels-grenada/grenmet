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

- The picture follows events as they happen. Below it sit two forms for the duty manager, "Add a log entry" and "Open an incident". Each reports the outcome. With scripts on, a failed submission keeps the fields on screen while the page stays open.
- A warning is never missed: active met warnings sit in a full-width banner at the
  top, above every section, in the `destructive` tokens (severe) or `warning`
  tokens (the rest), with the title, the severity word and the time it was issued.
  Colour is never the only signal: the severity is written out.
- Calm when nothing is wrong: no banner, then "No active warnings".

## Shell

Every screen except the wall screen sits in the shared admin shell
(`@barrelsgd/admin-kit`, ADR-0068; `docs/web/admin-kit.md`): sidebar with Now,
Incidents, Ops log and, for people who may read it, Safety (the organisation list at `/`), top bar with the page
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
   shared timeline. Drafts are read only here. On an open incident the officer
   can tick or undo a check, record an action, add a note or close the incident.
   Completed checks show the date and time in Grenada. Notes are separate and
   private notes are labelled. The private checkbox warns that a role without
   access will be refused and the text discarded.

   Notices appear once. A refused close explains outstanding required checks.
   If the incident closed while an officer was recording an action, the notice
   says it is locked and the action was not recorded. If a note or action could
   not be confirmed, the notice asks the officer to check the list below before
   trying again. A closed incident offers only reopening with a reason recorded
   on the timeline and in the ops log. Same tokens as the Now view.

5. **Ops log (`/<org>/log`, `/<org>/log/entries/<id>`):** one day's entries of a log,
   newest first, with a day picker, a search box and (for several logs) a log
   picker, all one plain GET form. An entry shows its updates and a form to add
   one. Same tokens as the incident screens; no wall variant.

6. **Shift handover (`/<org>/log/handovers`, `.../<id>`):** reached from the ops
   log. A form (shift start and end, note) and past handovers; one handover shows
   open items, items closed in the shift, an acknowledge button for someone else
   and a PDF download. Used on phones too: one column, 44 px controls.

7. **Safety (`/<org>/safety`, `/new`, `/<programme>/<id>`):** the screens of the
   `cases` module, for safety staff on a laptop and for reporters and action
   owners on a phone. In the menu, on Now and on an incident only for a person
   who may read safety issues.
   - *List:* "Needs you first" (investigations sent back, my actions, decisions
     waiting for me), then the open issues with late actions on top and the
     highest risk after them. Filters: step and risk now.
   - *Issue:* six steps, one box "What to do now", then report, risk,
     investigation, corrective actions and closing on one page.
   - *Risk grid:* a real table with one radio button per square. One Tab stop;
     the arrows move the way they point. Each square is named in full
     (likelihood, severity, level). The meaning of each level is ours only for the
     example grid; an organisation's own grid shows its own names alone.
   - *Two people:* each form carries a print of what the person saw. If that
     part changed, nothing is saved, the text stays, and a link shows the issue
     as it is now. A small gap between check and write is left until FastAPI
     takes the version itself. A risk is saved only at the level that was shown.
     While a form saves, its fields are locked and the focus is on "Saving…".
   - *From an incident:* the link is made, but title, place and time are copied
     only with "Use this ...": readers of an issue may not be readers of incidents.
   - *Unread issues:* each open issue is read on its own, 100 at most. When some
     are not read the page says so and never claims "nothing" or "0 late".
   - *Rights:* own work is never offered for one's own approval. Where FastAPI
     cannot say which right the person holds, the action is shown with a line
     saying who may do it.
   - Browser titles, addresses and logs carry no title, text or name of an issue.
   - No `loading.tsx`: with scripts off a streamed page would keep its skeleton.
     The Now card streams, and its waiting state is a working link.

## States

The view re-reads the picture every 15 seconds. A failed refresh keeps the last
picture on screen and says "Could not refresh, showing the picture from
HH:MM" so a stale screen never passes for a live one. Loading, an ended session
(back to sign-in) and an organisation the person does not belong to ("not found")
are separate screens. If a session ends during a plain form post, sign-in
returns the officer to the page that held the form without resubmitting it.
