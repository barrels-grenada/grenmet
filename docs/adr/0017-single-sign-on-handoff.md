# ADR-0017: Single sign-on handoff between app-scoped sessions

## Status

Accepted — 2026-11-15 by the owner (built and in use). Earlier status, kept for history: Built, awaiting owner acceptance. The owner accepts after a staging check: signing out of one app leaves the others signed in; "Sign out of all apps" ends every session; the handoff code is single-use and expires in 60 s. (proposed 2026-10-06; steps 1–4 per the exec plan, `src/auth/app_router.py` `/handoff` routes). Amended 9 Dec 2026 (#3081, joining). Amends ADR-0016 decision 1 ("There is no cross-app
single sign-on"). Implementation plan (archived, all four phases built): `docs/archive/app-sso-handoff.md`.

Amended by [ADR-0086](0086-one-front-door-sign-in.md) (11 Dec 2026): phone apps sign in through the handoff as public clients with PKCE.

## Context

ADR-0016 gives every subdomain its own session and host-only cookie on top of
one shared account. The owner wants to keep that, while letting a person who is
already signed in at `auth.barrels.gd` open another app without typing their
password again. Each app's session must still be separate: ending it in one app
leaves the others signed in.

Today staff apps (gaa-admin, cms) still share one legacy cookie on
`.barrels.gd` (ADR-0002), so signing out anywhere signs out everywhere.

## Decision

1. **`auth.barrels.gd` holds an account session** in its own host-only cookie.
   It is the only session that can start a handoff.
2. **Handoff, not a shared cookie.** An app without a session redirects to
   `auth.barrels.gd/continue?app=<key>&state=<random>`. If the account session
   is valid and the user is eligible for the app, auth asks FastAPI for a
   one-use handoff code and redirects to that app's registered callback URL.
   The app redeems the code server-side and gets its own new session.
3. **Codes are single-use, hashed, valid for 60 seconds** and bound to the app
   and the `state` value (stored in `AuthChallenge`). The redirect target comes
   from the app registry (`src/auth/apps.py`), never from the request. Only the
   app's web server can redeem a code: it must present the app's client secret,
   as an OAuth confidential client does. Apps without a secret don't take part.
4. **The registry says which apps take part** (those with a client secret) and what token an app
   session mints: `scope="app"` (ADR-0016 app claim; Events) or `scope="staff"`
   (unscoped staff token with the staff approval gate; gaa-admin, cms), so
   existing staff routes keep working.
5. **Sign-out:** an app's logout ends only that app's session; signing out at
   `auth.barrels.gd` ends the account session and every app session.
   The sessions page lists sessions per app, each with its own end action.
   Amended 27 Dec 2026 ([ADR-0086](0086-one-front-door-sign-in.md)): the logout of a
   staff app ends the whole sign-in of that browser. The 30 Dec amendment extends
   this to every browser app. A phone app still ends only its own session.
6. **Eligibility is unchanged:** the handoff checks `app.<key>.access` exactly
   as a direct sign-in does, so a resident's account never reaches staff tools.
   Staff apps require an admin to grant access.
7. **Joining is explicit, once.** Superseded by the 9 December 2026 amendment
   below (#3081); the one-click "Join <app>?" screen, the 26 Nov 2026 "straight
   in" amendment and the join-intent cookie no longer apply to self-service
   apps. Staff apps still ask for access on a screen.
8. **Public accounts and staff requests (step 4).** Anyone can sign up and sign
   in at auth.barrels.gd; staff approval moves from sign-in to staff routes and
   staff-app handoffs. Accounts ask for staff access from their account page,
   and only those requests (plus approved staff) appear in staff setup.

## Consequences

- Each subdomain keeps its own cookie, session, logout and analytics (ADR-0016),
  with no password prompt when the account session is already live.
- A stolen account session can mint app sessions; the account session therefore
  keeps 2FA, new-device alerts and "sign out everywhere".
- `SESSION_COOKIE_DOMAIN` and the shared `.barrels.gd` cookie are gone (step 3):
  every app has its own cookie name, so leftover `grenmet_session` cookies are
  ignored and everyone signs in again once.
- Every participating app adds `/auth/start` and `/auth/callback` route
  handlers (helpers in `@barrelsgd/auth/server`).


## CMS access amendment — 7 October 2026

Owner-approved: system administrators may explicitly grant any existing Barrels
account Writer or Publisher access to CMS, independent of GMS employment.
Publishers manage all CMS content but cannot grant access. No grant is the default.
CMS therefore uses app-scoped tokens, replacing its initial staff-token path;
GAA Admin retains the staff gate. See the [CMS access guide](../../apps/web/cms/README.md).

## Leave and sign-out amendment — 15 October 2026

- **Leaving an app** is an account action on `auth.barrels.gd/apps`
  (`POST /auth/account/apps/{app}/leave`). It removes the app's default role and
  ends that person's sessions in that app only; the account, other apps and
  anything granted another way (a staff-granted role, an organisation
  assignment) are untouched, and the reply says when access remains. Staff apps
  are not self-service and cannot be left this way. Joining from the same page
  uses `POST /auth/account/apps/{app}/join` with the same rules as the
  handoff.
- **App sign-out lands on auth.** Redirecting an app's Log out straight to its
  sign-in sends the browser back through the live account session and signs it
  in again, so gaa-admin and cms now land on `auth.barrels.gd/signed-out`, which
  offers Sign in again or Sign out of all apps. Apps whose pages are public
  (Events, gms, mbia) are unchanged. Since 30 December 2026 every browser app's
  Sign out ends the account session here too (ADR-0086, amendment "one Sign out").
  After a phone app's Sign out the page still offers to end the browser sign-in.

## Simple join amendment — 16 October 2026

Owner-approved, to make registration and onboarding as simple as possible:

- **Email verification never gates access.** We still send the verification
  email, people can verify from Security, and administrators see the status,
  but sign-in, joining, app access and staff approval no longer wait for it.
  Accepted risk: someone can register an address they don't own; staff tools
  stay protected by administrator approval, and staff setup warns when an
  address is unverified.
- **Every app asks "Join <app>?" once** (information sites no longer join
  silently). Self-service apps join instantly.
- **GAA Admin (admin.barrels.gd): Join requests access.** It records the staff
  access request; the person sees "waiting for approval" until an
  administrator approves in staff setup.
- **CMS stays granted, not joined:** a superuser gives Writer or Publisher.

## Amendment — 9 December 2026 (#3081)

Owner: "email, code, straight in". Replaces decision 7 for self-service apps.

- The 120-second join-intent cookie and `apps/web/auth/src/lib/join-intent.ts`
  are gone, and so is the "Join <app>?" screen for self-service apps.
- The handoff start issues the code and marks it. The role is granted when the
  app redeems the code, after the `state`, source-session and self-grant checks,
  so only the app that started the sign-in can cause the grant (default role
  only, audited `role_auto_grant`). A `/continue` link someone else wrote joins
  nobody. The exception is `account`, which has no join prompt and is granted
  at handoff start.
- Staff apps keep the screen (409 "Request access"), and an explicit
  `join: true` still grants at once.
