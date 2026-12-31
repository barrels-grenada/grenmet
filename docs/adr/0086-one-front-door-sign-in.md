# ADR-0086: One front door: every app signs in at auth.barrels.gd

## Status

Accepted 11 Dec 2026 (owner decision, #3611). Step 1 built: public clients and
PKCE in the handoff, and the shared sign-in client in `packages/pwa-kit`. Step 2
built for Salesbus (#3611): it is the first public client and keeps everyday
session lengths. Shop Keeper has switched too (#3750): same PKCE handoff, scrubbed return address,
`localStorage` session and `prompt=login` after sign-out; it follows the everyday session rule (the 24-hour cap of #3630 was lifted on 15 Dec 2026, #3757). Janitor has switched too (#3751), the same way, with no cap of its own. The Events Scanner organiser has switched too (#3753): public client `ticketing`, return address `/organiser`, authenticator still required, everyday session rule and `sessionStorage` kept. Step 5 tidy-up (#3757) built in part: Events web has no sign-in form or email-code route of its own (the handoff only), and the "add an authenticator" sentence points to `account.barrels.gd/security`. The phone apps' own `/auth/apps/{app}/email-code/*` routes are removed behind a setting (#3777, next PR) that stays off until no installed copy calls them. Bookings (a web app with a server and a client secret, ADR-0017) already signed in only
at the front door; a staging journey now proves it (`tests/staging/bookings-front-door*.spec.ts`, #3611). The remaining steps
are tracked as #3749-#3757 under #3611. Amends
[ADR-0016](0016-app-scoped-accounts-and-sessions.md) (an app can be a public
client), [ADR-0017](0017-single-sign-on-handoff.md) (decision 3: "Apps without a
secret don't take part") and
[ADR-0061](0061-browser-only-app-sign-in.md) (decision 1: browser-only apps sign
in from their own pages; its option 2 is now chosen). Everything in those records
that is not named here still holds. Related: ADR-0063 (registered tills keep
device sign-in), ADR-0082 (passkeys), #3608, #3609.

## Context

Web apps with a server sign in at `auth.barrels.gd` and receive a one-use code
that their server redeems with a client secret (ADR-0017). The phone apps
(Salesbus, Shop Keeper, Janitor, Events Scanner) have no server, so ADR-0061
gave each its own sign-in screens on the existing `/auth/apps/{app}/*` routes.
That means four copies of the sign-in screen, session handling and second-step
screen, a different look and method order from the web apps, no passkey,
Google sign-in or "Continue as" in the phone apps, and the account's sign-in
page never learns which app the person is opening. ADR-0061 rejected option 2
(a handoff that needs no secret) as more moving parts; the owner has now
decided that one front door is worth it.

## Decision

1. **Every app signs in at `auth.barrels.gd`, phone apps included.** A phone app
   starts the ADR-0017 handoff and returns with a code. Its own sign-in screens
   are removed as each app switches (step 2). Supersedes the own-pages sign-in in
   ADR-0061 decision 1.
2. **Phone apps are public clients using PKCE.** They hold no client secret. An
   `AppDefinition` may be `public_client` with exact registered `redirect_uris`.
   For these apps the handoff start needs a `code_challenge` (method `S256`
   only) and a registered `redirect_uri`, and the redeem needs the matching
   `code_verifier` and the same `redirect_uri`, with no `client_secret`.
   Confidential clients (web apps with a server) are unchanged.
3. **Session length and "Continue as"** (built in later steps, not here): phone
   apps keep people signed in instead of ending with the tab: Salesbus, Janitor and
   Shop Keeper follow the everyday rule (30 days absolute, 14 days idle; the 24-hour
   caps of #3630 were lifted by the owner on 15 Dec 2026, #3757); the Events Scanner
   follows the everyday rule too (a privileged person keeps the work rule, see the amendment of 27 Dec 2026); registered tills keep device sign-in (ADR-0063);
   `auth.barrels.gd` offers "Continue as <name>" for everyday apps, while staff
   tools still ask for a fresh code.

## Security design

- **Same code as today.** One-use, 60 seconds, hashed, stored as an
  `AuthChallenge` bound to the app, the `state` (digest), the source account
  session, and now the PKCE challenge and the redirect URI.
- **PKCE, S256 only.** The challenge is base64url(SHA-256(verifier)), 43
  characters. `plain` and a missing challenge are refused at the start; a missing
  verifier is refused at redeem before the code is touched (as a wrong secret
  is today); a wrong verifier, state, redirect URI or app spends the code, so it
  cannot be retried. Comparisons are constant time.
- **Exact redirect URIs.** The registry holds them (https, no query or fragment;
  `http` only for localhost). The request value must equal one entry, with no
  prefix, wildcard, trailing slash or case folding. The redirect goes to the
  value the API returns, never to one `auth` computes. A redirect URI is never
  taken from the request for a confidential client.
- **No new reach.** Public clients are scope `app` only (never staff). The same
  eligibility, join-on-redeem, authenticator, privileged-MFA and absolute-lifetime
  rules apply, because the redeem shares the confidential path after the proof.
  Only an account session (not an app session) can start a handoff.
- **Interception.** The code travels in the browser's address. A stolen code is
  useless without the verifier, which stays in the app's per-tab storage and goes
  only to the API over TLS. State ties the return to the tab that started it and
  is checked and cleared once.
- **The return address is scrubbed (requirement for every app that signs in this
  way).** Until it is redeemed the code in the address is a bearer secret: anyone
  who can send a signed-in person a `/continue` link with their own challenge and
  the registered redirect URI gets a code issued silently, and whoever reads the
  address on the return page (error reporting, analytics, an extension) could
  redeem it. So on every return that carries `code` or `error`, valid or not, the
  app replaces the address in the history with a cleaned one (`code`, `state`,
  `error` and `error_description` removed) before any request, error report or
  analytics event, and never logs or reports the address. `readCallback` in
  `packages/pwa-kit` enforces this by requiring a `replaceUrl` callback it calls
  before returning, and each app's tests assert it.
- **Rate limits and CORS.** The redeem keeps `60/minute` keyed by
  `handoff_redeem_address`; the start keeps `60/minute`. No CORS origin is added:
  a phone app's origin is already allowed for its own sign-in routes (ADR-0061).
- **Registration.** `AppDefinition` refuses, at construction, a public client
  with a secret, with no redirect URIs, in staff scope, or with a redirect URI
  that carries credentials (`user:pass@`), a query or a fragment, is not https on
  the app's own origin (`url`), or is `http` loopback outside the `local`
  environment. A code issued to a public client is refused by a confidential
  redeem of the same app, so a registry change cannot downgrade a live code.
- **Redeem reply.** The same `SessionLoginResponse` the email-code verify
  returns, so each app's session handling (ADR-0061 decision 2) stays as it is
  until a later step changes lifetimes.

## Session token storage in the phone apps (step 2, Salesbus)

Decision 3 asks for 30 days absolute and 14 idle. ADR-0061 kept the session
token in `sessionStorage` so closing the tab ended it, and the longer lifetime
means nothing if a phone that kills the home-screen app each day loses the
token, so a switched app keeps the **session token in `localStorage`**. The
**access token stays in memory** (15 minutes) and nothing goes in a URL,
IndexedDB or a cache. The reasoning:

- The server owns the lifetime: absolute 30 days, idle 14 days, ended on
  revocation or sign-out everywhere, and carried through every refresh.
- The token rotates on every refresh and a replay of an old one ends the session
  (#3047), so a copy taken from storage stops working the first time the real app
  refreshes, and the thief is not silently kept.
- The exposure is script reading `localStorage`: the app is static with no
  third-party scripts and a strict CSP without `unsafe-inline`
  (`pwa-kit-pages-headers`), and the return address is cleaned so no code is
  left to read.
- A person who loses a phone ends the session from `account.barrels.gd`
  ("Sign out everywhere"), as for any other app.

The sign-in attempt (verifier, state) stays in `sessionStorage` for the round
trip and is removed on the first read of any return. Shop Keeper, Janitor and
the Events Scanner follow the same rule when they switch, except the Events
Scanner, which follows the everyday rule (a privileged person: 12 hours) and keeps `sessionStorage`.

Shop Keeper's possibly-recorded sale (request body, basket, cash typed; no token, no customer
details) is also in `localStorage`, under `shopkeeper.sale.<user>.<business>` (owner decision,
14 Dec 2026, #3778): an app restart must not lose the record that lets the till ask the server
about the same idempotency key. It is removed on a definite server answer, by a sign-out that has
named it, and otherwise at the next start of the app after 24 hours (same exposure class as the session token above).

## Sign-out on a shared phone: `prompt=login`

Sign out in a phone app ends only that app's session, but `auth.barrels.gd`
keeps its own account session (30 days, 14 idle). Without more, the next person
holding a shared van phone would tap "Sign in with Barrels" and the handoff would
issue a code silently, so they would become the previous driver with no
credential (before this ADR a fresh emailed code was needed). So:

- **The app asks for a fresh credential.** Sign out sets a not-secret flag in the
  app; while it is set the sign-in address carries `prompt=login`, and the flag
  is cleared when the next sign-in is adopted. The `pwa-kit` client takes
  `freshCredential` for this.
- **auth honours it.** `/continue` with `prompt=login` never issues a code on the
  live account session. It shows "Sign in again to continue" with one button;
  that ends this browser's account session only (other devices keep theirs) and
  returns through the sign-in page to `/continue` **without** the prompt, so the
  code is issued after a fresh credential and the loop ends. With no account
  session, `/continue` goes to sign-in and drops the prompt. Any other value of
  `prompt` is ignored.
- **The person can also end the browser sign-in.** Ending only the app
  session leaves the previous person's account session on the phone, usable
  from auth.barrels.gd or any other Barrels app there, and removing `prompt=login`
  from an address would sign in silently. So when the phone is online the app's
  Sign out continues to `auth.barrels.gd/signed-out?app=<key>&device=1`
  (ADR-0017's page for an app's Log out). It says in plain words that the phone is
  still signed in to the Barrels account and offers a button, "Sign out of
  Barrels on this phone", a server action that ends this browser's account
  session and the apps opened with it. "Stay signed in" leaves them open. The `prompt=login`
  flag stays as the fallback for an offline sign-out or a person who skips the
  button. The page only looks up the label of a registry-shaped app key.
- **Everyday sign-ins are unchanged.** Without the flag, a signed-in person is
  handed straight back; the owner's "Continue as <name>" (build step 3) belongs
  to that path and does not apply after a sign-out.
- The flag is a hint from the app, not an enforcement: a person can drop it from
  the address, which only matters to someone who already holds the phone and its
  live account session.

Two instances of an app (a second tab, or the installed app beside the browser)
share the `localStorage` session token. Each refresh replaces it, so an instance
re-reads the stored token under a Web Lock before it refreshes and follows
`storage` events; otherwise a stale copy would be replayed and the server would
end the session as a reuse. A pasted, used or foreign `?code=` or `?error=` while
signed in is ignored: the session stays and the address is cleaned. A return this
window started itself (its stored attempt matches) is redeemed even then: the person
who just signed in takes over and the session they replace is revoked on the server.
Where an app keeps waiting work (Janitor, Bus), it is first sent as the person who made it,
for at most ten seconds. If work of anybody else is left, or a refusal nobody dismissed,
the app asks, with the new session in memory only, whether or not the old session still
lives. A refused return, or a window reloaded before the sign-in finished, signs nobody
out: the sign-in screen says who is still signed in and offers to sign them out.

The rules on a shared phone:

- **What is deleted is what was counted.** A press deletes exactly the pieces the screen
  counted, per person. Work that arrives later stays under its own person, and the end of a
  session deletes none. Nobody else can see, open or send it, and it goes when the app is
  opened after 12 hours (24 for work the server refused). Janitor and Bus tell its owner, and only
  them, what was not sent, until they have read it or for 7 days.
- **A sign-out ends only the person it names.** It first checks that they are still the one
  signed in. If not, or if the phone gets no answer, nobody is signed out. The exception,
  in all four apps, is "Sign them out" for a person the phone cannot name. Janitor and Bus then
  show the full count without a name, and delete that work once the person confirms.
  Shop Keeper deletes no sale record then, and Salesbus keeps no work.
- **A window whose person was replaced is finished.** Its open calls and later steps fail and
  never run as the new person, until a sign-in finishes in it. Janitor and Bus also offer "Go on
  as" the new person there, which starts afresh as them.
- **"Stay"** ends the new session on the server. The fresh-credential flag is set from the
  question on (only going on clears it) and when the server ends a session, so the
  next sign-in in that app cannot continue as the person who was turned away. The app then
  opens the signed-out page, where one tap ends that person's account session in the browser.

## Amendment, 14 Dec 2026 (owner decisions on #3630, after an industry-practice check)

Checked against NIST SP 800-63B-4 session rules, OpenID Connect (`auth_time`,
`max_age`, `prompt=login`) and Google's passkey guidance.

1. **Two session rules only (owner decision, 15 Dec 2026, #3757).** Every app uses
   the everyday rule (30 days, 14 days idle), the Events Scanner included. A person
   who holds privileged access, and staff-scope and CMS apps, get the privileged rule
   (12 hours, 30 minutes idle). The per-app caps (Shop Keeper and Janitor 24 hours and
   4 idle, Scanner 12 hours) are removed, and `privileged_members` no longer changes
   lifetimes (it still drives authenticator enrolment). `max_session_hours` and
   `max_idle_minutes` stay on `AppDefinition` as an unused way to shorten a session,
   because the generic cap mechanism and its tests read them. Supersedes #3630/#3832.
2. **Step-up is checked by the privileged tool itself.** A staff tool or the Events
   Scanner never opens on a long-lived account session just because one exists.
   The account session's `auth_time` is when its credential was presented
   (`signed_in_at`; a refresh carries it, a new sign-in makes a new session).
   `handoff_start` refuses when it is older than the app's
   `fresh_login_seconds` (10 minutes for staff-scope apps and the scanner), and
   `handoff_redeem` checks again, so a code cannot be redeemed after the sign-in
   has aged. The refusal is a 403 with the stable code `fresh_login_required`;
   `auth.barrels.gd` answers it by sending the person to sign in again (the same
   `reauth` screen as the second-step case) and back to `/continue`. The
   check is made where the app session is minted, and the screen only makes it
   convenient. Staff routes check `auth_time` themselves too (#3842): the bearer
   path (`CurrentUser`) and the browser-cookie path (`browser.get_cookie_user`,
   behind `BrowserUser` and `CookieUser`) accept an account session (the hub's, a
   password sign-in's, anything that is not a staff app's own session) only while
   its sign-in is under 10 minutes old, with the same 403 `fresh_login_required`.
   So a copied account-session secret, refreshed into an access token or sent as
   the browser cookie, opens staff routes only within those 10 minutes. Routes
   on other dependencies (own-account `AccountUser`/`OwnAccount*`, organisation
   callers, app-scoped `app_user`) do not apply this rule. A staff app's own session was fresh at its handoff and
   lives its normal length; the caller's-own-account routes are unaffected. CMS,
   which is not staff scope, has no freshness check yet and is an owner policy
   question (follow-up issue). Everyday apps keep
   "Continue as <name>" (decision 3). Built for staff apps and the scanner (#3630).
3. **Sign-out depends on the device (decision e, not built; replaced by the amendment
   "one Sign out" below).**
   - *Shared device* (a till, a cleaner's phone): signing out ends the shared
     account session everywhere on that device, so the next person cannot open any
     Barrels app as the last one.
   - *Personal device*: signing out of an app ends only that app's session, with an
     "Also sign out everywhere" choice (what the "Sign out of Barrels too" step in
     the sign-out round 2 already offers).
   - Back-channel logout (the account session ending tells each app) is wanted for
     both and stays a later step.
   - **Open design choice: how does the device say which it is?** Options:
     (a) *per app default*: Janitor, Shop Keeper and the Scanner are shared,
     Salesbus, Events and the account are personal. Simple and predictable, wrong
     for a cleaner who owns the phone; (b) *the person says so* at sign-in ("This
     is a shared phone", kept in the app's storage): honest but one more tap and a
     person can pick wrong; (c) *infer it* (several accounts seen on the device,
     user agent): unreliable and surprising; (d) *register the device* as in
     ADR-0063 tills: strongest, heaviest. Recommendation: (a) with (b) as the
     override. Skipped until the owner chooses, because it changes what sign-out
     means for people who never asked.
4. **Passkeys are offered to everyone** with "Not now" and a 90-day cooldown; the
   offer is already built behind `passkeys` and `passkeys-pilot` (ADR-0082
   decision 10) and is switched on by the owner after phone checks. Recovery codes
   and the emailed code stay (#3756).

## Amendment, 15 Dec 2026 (#3976: Continue link and newsletter)

The front door stays email, 6-digit code, account made at verify, and nothing on the form depends on whether the address has an account. Two additions:

1. **The code email also carries a one-tap Continue link**, the same challenge as the code: one use, 10 minutes, and using either spends both. It signs in only the browser that asked for the code (a host cookie whose digest the API holds); on another device it is refused with nothing spent and the page says to go back to the first device. Opening the link only shows a button, so mail scanners spend nothing.
2. **Newsletter.** An unticked "Send me the Barrels newsletter" box on the sign-in form: a successful code or link confirms the `barrels` list, because the verified mailbox is the double opt-in proof. A public subscribe endpoint serves website boxes by sending a newsletter confirmation email whose link only confirms the subscription: it never signs in, makes an account or records Terms, because a link no browser is bound to must not open a session for whoever presses it. Opening its link changes nothing (the page shows the address and a Confirm button, so mail scanners subscribe nobody); after the button, the page offers "Create your Barrels account", which opens this front door with the address filled in. Verified accounts get an on/off switch on the Account home. (Since 27 Dec 2026 the box is on the first step of the account app's `/welcome` instead of the sign-in form, so signing in asks one question only. It stays unticked, and the mailbox is proven by then.)

## Amendment, 27 Dec 2026 (sign-in rules by kind of use, lock and quick unlock)

Owner decision: the rules follow NIST SP 800-63B-4, they are the same for every
organisation and app of the same kind, and going on after a break is easy. The limits
depend on what an app opens, never on one organisation's working hours.

| Kind of use | After no activity | Full sign-in |
| --- | --- | --- |
| Everyday apps: the account, Events, Bus, Salesbus, Janitor, Shop Keeper | 14 days | 30 days |
| Work apps (staff scope): GMS Admin, Barrels Admin, HR, Operations, the warning desk | locked after 1 hour, quick unlock | 12 hours |
| CMS, and a person with privileged permissions in an everyday app | 1 hour, then sign in | 12 hours |

1. **Both limits, and why.** NIST SP 800-63B-4 asks for a full sign-in at least every
   30 days at AAL1, and at AAL2 at least every 24 hours with at most 1 hour without
   activity. The everyday rule meets AAL1 and the work rule meets AAL2, so neither
   deviates from it. 12 hours is shorter than the standard asks, because one sign-in now
   opens every work app.
2. **Lock, not sign-out.** After the hour a work app refuses every read and write with
   401 `session_locked`; the session is kept. The page stays open under a cover, so
   what was typed is not lost. One proof opens it: the passkey, or the password. NIST
   (section 2.2.3) allows one factor here while the session secret is still in the
   browser. After 12 hours there is no unlock, only a full sign-in with the
   authenticator where it is required. Wrong attempts count on the same lockouts as
   the sign-in; wrong passwords from outside stop the password, not the passkey. An unlock is not a step-up: sensitive actions still ask for their own proof.
   A form that is sent in the last minutes, or as somebody comes back to the page,
   waits until the server has said that the session is open, and a write that is refused all the same is answered on the page. So
   the moment of the lock loses nothing that was typed. When the server does not answer,
   the form is not sent, the page says so, and the person sends it again. Without a
   connection the page keeps both limits by its own clock: an hour after the last key or
   press, and the end. What was typed in that time does not reach the server, so once the
   connection is back the page can ask for an unlock sooner than that hour. The wall view
   of Operations is covered at its time too, so no old picture stays on it. A form that
   changes while it waits is not sent; the page says so. The web apps can be newer than
   the API during a release or after a return to an older one: an API that does not know
   the question (404) has no lock, so the page works as before and asks again each minute.
3. **The unlock is for the same person only.** The page names the account it was opened
   for. When another account is signed in, the page stays covered. "Sign out and sign in
   as yourself" leaves the page.
4. **The passkey ceremony of an unlock runs on the app's own page**, because leaving
   the page would lose what was typed. This narrows ADR-0082 ("used on the auth site
   only") for this one purpose: the challenge is made for one session, and the only
   other origin accepted is the address of that session's app. Adding a passkey and
   signing in with one stay on `auth.barrels.gd`.
5. **Typing counts as activity**, and work in one staff app counts for the whole
   sign-in of that browser. A locked session is never opened by activity, only by an
   unlock. What a page reads by the clock is no activity, so a screen that nobody uses
   locks too, also the wall view of Operations: a screen that must stay on needs a
   sign-in of its own kind, which is not built. A warning comes 5 minutes before the lock ("Stay signed in") and 10 minutes
   before the end.
6. **One sign-in opens every staff app** for as long as it lasts and was used for work
   in the last hour. Replaces the 10 minutes of item 2 above for staff apps; the Events
   Scanner, and a staff route called with an account session, keep the 10 minutes.
7. **Sign-out of a staff app ends the sign-in of that browser**: its account session and
   its other apps. Amends ADR-0017 decision 5 for staff apps. Other devices keep theirs.
   Ending a staff app from the list of devices ends that device's sign-in the same way.
   The list marks every app of the sign-in that asks as this device, and "Sign out the
   other devices" leaves those alone.
   A new sign-in in the same browser ends the one it replaces, with its staff apps. The
   name of the person is on every page with "Not you?", and every sign-out names the
   account of its page: when another one is signed in by then, nothing ends. The account
   site ends a sign-in of this browser that is past its hour as well, whoever it belongs
   to: nothing stays open behind a sign-out, and that person signs in in full.
8. **A password reset link lasts 1 hour** at most and works once. It signs nobody in:
   the person goes on to the normal sign-in, with any second step. The time is written
   into a link when it is sent, so a link from before this rule keeps its up to 48 hours;
   two days after the release none is left. A newer link or a new password ends it sooner.

Rejected: a longer time without activity (outside AAL2); a PIN for the unlock (a new
secret to keep and to forget, where a passkey already opens with the device's own PIN or
fingerprint); extending the 12 hours by unlocking (the standard's total limit is
counted from the full sign-in).

## Amendment, 30 Dec 2026 (one Sign out)

This replaces item 3 of the amendment on the front door and extends item 7 above
to every browser app.

1. **"Sign out" in every browser app** ends the account session and all the Barrels
   sessions the person opened in this browser. It also signs them out of phone apps
   they opened in the same browser. Their other devices stay signed in.
   Barrels, Games and Learn open the confirmation page at `auth.barrels.gd/sign-out`.
2. **"Sign out everywhere"** ends every session on every device. It is a separate
   button on "Your devices" in the account and on `/sign-out` when the account is known.
3. **Browser apps send `this_device`** on `POST /auth/sessions/logout` for "Sign out".
   A phone app omits it and ends only its own session. The separate "Sign out of
   Barrels on this phone" button on `/signed-out?app=<key>&device=1` sends it.
   An app that lets a session go by itself (a 401, a refresh it
   does not keep, a sign-in that was replaced, "Sign in again" by the same person) does not send
   it, so their other everyday apps stay open.
4. **How the API knows the browser.** Sessions of one sign-in share its time. A person who
   signs in again each day in the same browser has older everyday apps open from an
   earlier sign-in, so each session also has a `browser_id`: a new sign-in gets a new one,
   the hand-off and a refresh carry it on, and a new sign-in of the same person joins the
   one it replaces (`next_session_token`). It is a random number on the server: no cookie
   holds it, and it says nothing about the device. For another person, everything of the
   replaced sign-in ends. The joined sessions get a new number together, so the secret of
   a sign-in that has ended can sign nobody out again and again.
5. **Limits.** An everyday app from a sign-in before this release has no `browser_id`; the
   signed-out page says how to check, and the session ends by its own time. A home-screen
   app with separate storage has its own account session and stays signed in when the
   browser signs out. Without a connection only the phone app itself is closed, and
   `prompt=login` still guards the next sign-in on a phone.
6. **A browser sign-out never fails in silence, and never ends somebody else's sign-in.** When the
   API does not confirm it, the person is told that they may still be signed in and can
   try the same sign-out again (`/signed-out?done=not-ended`). Every sign-out form names the account its
   page was drawn for; when another person is signed in now, nothing ends and the app says so.

Rejected: a sign-out that depends on whose device it is (the person has to know and to
choose); ending every device from the everyday button (signing out of the computer at
work also closed the phone).

## Consequences

- One sign-in look, method order and second step for every app; a passkey added
  to `auth.barrels.gd` (ADR-0082) works in every phone app.
- A phone app leaves its page for `auth.barrels.gd` and returns. Each app must be
  tested on an iPhone and an Android home-screen install: a home-screen app can
  open the sign-in in another browsing context, where per-tab storage of the
  verifier is not shared. Step 2 settles the storage choice per platform.
- `AppDefinition.sso` is true for a public client; the account's "your apps"
  list includes them.
- Own-pages sign-in routes (`/auth/apps/{app}/email-code/*`) stay until each app
  has switched and are then removed (step 5).
- Step 5 status (15 Dec 2026, #3757): done for Events web, the stale
  `auth.barrels.gd/security` texts and "two session rules only" (the per-app caps
  are lifted). Still open: removing the phone apps' own email-code routes (#3777;
  the switch stays off until no installed copy calls them).
- Later steps: switch Salesbus, then Shop Keeper, Janitor and the Events Scanner;
  app name and icon on the sign-in page; session lifetimes; "Continue as".
