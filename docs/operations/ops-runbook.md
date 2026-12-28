# Ops picture desk: runbook and pilot checklist

**Status:** Active runbook (deployed on Cloudflare Workers, no public address yet; checklist reflects the code today).  
**Owner:** Barrels Grenada engineering. **Client:** GAA (operations).
**Last updated:** 2026-12-16. **Issues:** #3785, #1887, #2872.

The app is `apps/web/ops` (`ops.barrels.gd/<org>`, GAA at `/gaa`). Context:
`apps/web/ops/AGENTS.md`, lane spec `docs/design/ops.md`. It is **deployed on
Cloudflare Workers, with no public address yet**, so the checklist below says what the code does today and what is still
open.

## Wall-screen mode

Open `/<org>?wall=1` (or the "Wall screen" link on the Now view) on the screen
fixed to the wall. Both screens show the aviation warnings and, beside them, the
public weather warnings of GMS (the list of the weather site), and all times are
Grenada time. The wall shows only a count for the ops log.
The server strips entry text before it reaches the wall browser. The wall uses
type of 30 px and up, with no forms, sign-out or menu, and no pointer needed. It re-reads
the picture every 15 s, shows "Updated HH:MM" at all times, and says so when a
refresh fails, hangs for 10 s, or no good answer has come for 60 s (the old
picture stays, marked stale). It asks the browser to keep
the screen awake where supported. Escape (or the "Exit wall screen" link) goes
back to the desk view.

This hides entry text from the wall page and its poll, but the wall account's session can still call the API: a real boundary needs a wall-only account without `opslog.entries.read` (below).

Setting up a wall screen: run it under a **dedicated account that holds only
the organisation's `opspicture.read`** and no write key (`opslog.entries.write`,
`incidents.incidents.write`), never a controller's own account: the screen is
unattended and visible, so it must not be able to write or inherit a person's
access. Sign that account in open the wall address in a full-screen
or kiosk browser (`F11`), leave it. After 1 hour without activity the screen locks
like every staff page (ADR-0086, amended 27 Dec 2026), because its own refresh is no
activity: unlock it there. After 12 hours it needs a full sign-in. A sign-in of its own
for a screen that must stay on is not built, so do not rely on an unattended wall. Check from 3 m on the real screen before the pilot.

## Common problems

| Symptom | Cause | Fix |
| --- | --- | --- |
| "Public warnings cannot be read right now" | The list of public warnings did not answer; the rest of the picture is fresh | Look at the weather site or ask the forecaster. It clears with the next good read (15 s) |
| "Could not refresh, showing the picture from HH:MM" | API or network down; the screen keeps the last picture | Check status.barrels.gd and the screen's network. Do not rely on the picture until it clears |
| "Locked" on the wall screen | 1 hour without activity | Unlock with the passkey or password of its account |
| Sign-in page on the wall screen | Session ended | Sign in again |
| "Not switched on" on a card | The organisation lacks that module | Entitlements in admin |
| Forms say "Your role does not allow this" | Missing `opslog.entries.write` or `incidents.incidents.write` | Grant the role in admin |
| "no ops log yet" | The organisation has no open log | Create one in the ops log module |

## The 12-point checklist (#2872) for the ops app, 16 Dec 2026

Y met in code, P partial, N open. "Owner" means GAA or the repository owner
must act.

| # | Item | State | Evidence or next step |
| --- | --- | --- | --- |
| 1 | Owner, one-page brief, client signer | N | Needs a GAA signer (owner action, #2910). This page is the brief's runbook half |
| 2 | Status component on status.barrels.gd | N | App has no public address yet; add a component fed by `/api/health` when it does (owner: Better Stack) |
| 3 | Errors reach Sentry, someone alerted | N | No Sentry in the app yet (follow-up with deployment) |
| 4 | Backup and restore | Y (n/a) | The app holds no data; every record lives in the API database, covered by the nightly encrypted backup |
| 5 | End-to-end tests on the top 3 journeys | P | Unit and route tests cover the picture, the two forms and wall mode. Staging journeys (see the picture, add an entry, open an incident) need the deployment |
| 6 | No placeholder in the navigation | Y | No navigation beyond the home list, Now view and wall screen |
| 7 | Security headers, CSP enforced, permissions on every action, access reviewed | P | Nonce CSP enforced (#2348); same-origin check, FastAPI permission on every call, body capped at 64 KB. Access review is an owner step |
| 8 | Phone width, slow connection, offline | P | Layout is responsive and a failed refresh keeps the picture. No offline support (controllers are at a desk or wall) |
| 9 | Accessibility: contrast, keyboard, labels | P | Labelled controls, text severity, semantic tokens, keyboard exit from wall mode. Axe journey comes with the staging journeys |
| 10 | Client export and audit trail | P | Writes go through `opslog` and `incidents`, which keep their own audit records; an export of the picture is not built |
| 11 | Runbook and AGENTS.md | Y | This page and `apps/web/ops/AGENTS.md` |
| 7a | Wall screen account is read-only | N | Create the dedicated `opspicture.read`-only account for each wall screen and review it with the access review (owner action). The wall view shows no forms at all, so a write key is never needed |
| 12 | Pilot group used it for a week, client signed off | N | Needs deployment, then a named GAA pilot group and a signer (owner action) |

### Needs GAA or the owner

1. Item 1 and 12: name the GAA signer and the pilot group; run the pilot week.
2. Item 2: Better Stack component once the app is deployed.
3. Item 7: the dedicated read-only wall-screen account, and access review.
4. Check wall mode on the real wall screen from 3 m (acceptance in #3785).

### Needs a later engineering slice (deployment)

Items 3, 5, 9 (axe) and 2 need the app deployed (compose or Workers, DNS, release
scope, secrets).
