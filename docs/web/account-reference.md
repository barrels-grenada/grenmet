# Account app reference

**Status:** Active reference  
**Owner:** Barrels Grenada engineering  
**Last updated:** 2026-12-19

How the Account app works, moved unchanged out of `apps/web/account/AGENTS.md` so agents load it only when they work on that area. The AGENTS.md file keeps the rules in short form and says which section to read. Paths without a folder are under `apps/web/account/`. Keep this file current in the PR that changes the behaviour.

Port **3018**. A person's Barrels account at `account.barrels.gd` (ADR-0057): the
profile (name, email, profile photo, account details, staff request), security
(two-step sign-in, recovery codes, sign-in methods, email, password), sessions,
my apps, my access (roles and permissions), rewards, tickets, my organisations
and the organisation rewards admin. Sign-in stays on `auth.barrels.gd`
(`apps/web/auth`): this app never shows a sign-in form (the Security page asks for a new password and an emailed confirmation code, never a sign-in one).

## Auth pattern

- Single sign-on (ADR-0017): `/auth/start` hands off to `auth.barrels.gd`,
  `/auth/callback` redeems the one-use code with `ACCOUNT_SSO_CLIENT_SECRET`,
  `/auth/logout` (the avatar menu's "Sign out") ends the account session and every browser app opened here (ADR-0086, "one Sign out"); `/auth/logout-all` ("Sign out everywhere" on Your devices) ends every session on every device and lands on auth's "signed out of your Barrels account" page (`all=1`). The form carries `account`, the person the page was drawn for: when another account is signed in, nothing ends and the app answers with a short page that says so; a form that names none, or an outage, ends this device only (`signOutOfAllAppsResponse`, `refuseSignOutOfOther`, `@barrelsgd/auth`). Registry key `account`
  (`apps/api/fastapi/src/auth/apps.py`). Live status: `https://account.barrels.gd/api/health`
  (Better Stack monitor, below).
  `ACCOUNT_SSO_CLIENT_SECRET` exists in the staging and production GitHub
  environments (checked by name, 8 Dec 2026; agents cannot read the value). The
  callback returns 503 while the secret is empty. The account app asks no "Join" question: its default role is granted on
  first sign-in (#1335).
- The session is a host-only `ACCOUNT_SESSION_COOKIE_NAME` cookie
  (`account_session`). `src/lib/session.ts` exchanges it for an app-scoped
  access token on the server; FastAPI checks the token on every call.
- `src/proxy.ts` is closed by default: only `/signin`, `/auth/*` and `/api/*`
  pass without a cookie. Every page needs a session.

- **Newsletter:** the name step of `/welcome` has an unticked "Send me the Barrels newsletter" box, only for a proven address that is not on the list; `saveNameAction` joins after the name is saved and a failure there never stops the step.
- **Newsletter switch (#3976):** the home shows `NewsletterSwitch` (a plain form, `src/app/newsletter/actions.ts`) for a verified account; switching on confirms at once (the mailbox is proven), off never touches a pending row. A failed read hides it.

## Browser-to-API calls

- **The account of the page:** a page works for the account it was opened for.
  `AccountPage` gives its forms that account (`PageAccountProvider`, `usePageAccount`,
  `PageAccountField` in `components/page-account.tsx`) and draws them afresh for another
  one. The action compares it with the account of the very token it uses
  (`accountRefusal` in `lib/page-account.ts`) and refuses another or a missing one. Every
  change through the proxy, and the data download, names it in `X-Page-Account`
  (`usePageClient`), or the proxy answers 412 `account_changed` without calling the API.
  A new form that changes the account sends it and compares it the same way. The
  exceptions are actions that the API itself ties to one person or organisation: an
  invitation, a guest booking to claim, a device to sign out, and an organisation's
  rewards and analytics.
- The browser calls `/api/v1/*` on this host. `src/app/api/[...path]/route.ts`
  checks the Origin on writes, exchanges the cookie for a bearer token and
  forwards to FastAPI. Only `/api/v1/` paths are forwarded; the body is read with
  a 6 MB cap; redirects (the 307 for a photo) pass through and are never followed.
  The helpers come from gaa-admin (`api-proxy-target.ts`, `request-guards.ts`)
  and are copies; extracting one shared proxy is a follow-up.
- The generated client points at the same origin (`src/lib/api-client-setup.ts`).
  A panel makes its client with `createPanelQueryClient` (`src/lib/query-client.ts`):
  a press without signal fails at once and is never sent later.
  Only mutations (upload, remove) use React Query hooks from
  `@barrelsgd/api-client`. The photo is read on the server
  (`src/lib/profile-photo-api.ts`, `authApiFetch` with the generated Zod schema).
- Photos are shown with a plain `<img>` (through `profilePhotoSrc`, which adds
  `size=256` and a `v=<version>` cache-buster), never `next/image`.

## Profile photo

- `src/lib/profile-photo-rules.ts`: the format (JPEG, PNG, WebP) and the 5 MB
  limit are checked in the browser before any request. The API decides the real
  format and dimensions from the bytes.
- `src/lib/profile-photo-error.ts`: shows the API's `detail` only for 413, 415,
  422 and 503, and only when it is a string; 401/403 ask for a fresh sign-in;
  anything else gets the fallback sentence.
- `src/components/profile-photo/profile-photo-panel.tsx`: the client panel.
  Its Content-Type comes from the chosen file, matching the generated literal.

## Routes

```text
src/app/
  page.tsx                     ← account home (Google Account pattern): hero (avatar + edit-photo badge, name, email), search, shortcut chips, "Finish your profile" only while a step is left (#2476), then the card groups (every row links to its page; a row without `href` would show "Coming soon"). Nothing is filled in here; `LegacyHomeAnchor` sends the old `/#profile-photo` and `/#appearance` links on
  organisations/[organisationId]/analytics/page.tsx ← Organisation analytics (#3997, ADR-0075): owners and admins see their organisation's daily totals (7/30/90 days via `?days=`, plain links), counts only, days under 5 withheld by the API (never merged); a CSV link to `/api/organisations/<id>/analytics/export` (proxy to the API export); the owner switches the dashboard on or off with a plain form post (`actions.ts`, outcome in `?switch=`). Members see an explanation and no API call
  profile/page.tsx             ← Personal info (#2476): photo upload/replace/remove (`#profile-photo`), then Details rows (name, email, phone, username, member since) with their edit links, the staff request or note; `?saved=` line after a save; each read on its own (`loading.tsx`)
  profile/username/page.tsx    ← Choose your username (#2680): warning before the first save, suggestions from the API, the one 14-day fix; the API decides the state (`first`/`fix`/`locked`) and the web app only mirrors it; `saveUsernameAction`
  profile/date-of-birth/page.tsx ← optional date of birth (#3425, ADR-0085 s5): `saveDateOfBirthAction` PATCHes `date_of_birth`; the copy states the later-only rule up front, a 403 shows it (not a sign-out), and a person who removed their date sees why they cannot add one; the date is never reported
  welcome/page.tsx             ← onboarding (#3427): `?step=name|preferred|phone|address|dob|photo|preferences` (default: first empty field, so it resumes on any device); reuses `NameForm`/`PhoneForm`/`AddressForm`/`DateOfBirthForm` with `onboarding` (a hidden field makes `saveNameAction`/`savePhoneAction`/`saveAddressAction` go to the next fixed `/welcome?step=` instead of `/profile`); every step has a plain "Skip this step" link and "Skip setup" posts `finishOnboardingAction`, which PATCHes `onboarding_skipped` on the profile (holds on every device) and sets the `account_onboarding_done` cookie as a fallback (this device only, no personal data); the optional `preferred` step (`savePreferredNameAction`) is what the home hero greets the person by. Home redirects to it once while `name_is_placeholder` and no cookie; nothing blocks sign-in. The date-of-birth step (also at `/profile/date-of-birth`) shows the later-only rule and, after a removal, why none can be added; a 403 stays on the step. Not built yet: XP (ADR-0085, #3416)
  profile/address/page.tsx     ← optional postal address in Grenada (#3427): `AddressForm` (street, optional second line, town or village, parish or island from a fixed list; the country is Grenada and not sent), `saveAddressAction` PATCHes `address` as a whole (the "Remove address" button posts `intent=remove` and sends null); the purpose is said beside the field; nothing typed is reported. Works without scripts (a plain form post, "Skip" a plain link)
  profile/name|phone/page.tsx  ← one-field editors; server actions in `profile/actions.ts` PATCH `/auth/users/me/profile`, then `/profile?saved=…`
  appearance/page.tsx          ← Appearance (#2476): the theme choice (`ThemeChoice`); a "Data & privacy" row beside notification preferences
  security/page.tsx            ← Security: two-step sign-in, recovery codes, sign-in methods, email change (server read, client mutations)
  security/page.tsx (Passkeys, #3094) ← hidden when `GET /auth/passkeys` is 404 (flag `passkeys` off); `components/passkeys/` lists, renames and removes through the generated hooks; a `recent_sign_in_required`/`two_step_session_required` 403 on remove shows `SignInAgainForm` (`/auth/reauth`, back to `/security`), never the inline confirm, because the API ignores that proof for passkeys; "Add a passkey" links to `auth.barrels.gd/passkeys/new?returnTo=<this origin>/security`
  security/password/page.tsx   ← change password (inline "Confirm it's you" only when the API asks; no current-password box; this device stays signed in, the others end, #3083), or for an email-code account `AddPasswordForm` (#3078): two fields right after a code sign-in, else an inline emailed 6-digit code; this session stays signed in
  security/sessions/page.tsx   ← devices signed in, sign one out, sign out everywhere
  apps/page.tsx                ← my apps (#2728): a logo grid in two shelves, "Your apps" and "More apps" (both always shown); a joined tile with a known address opens the app, any other tile opens its sheet (native `<dialog>`, `components/app-gallery/`); every sheet trigger is a real link to `/apps?app=<key>`, which shows the same details in the page without script; Join, Leave and the wording live in the sheet (`apps/actions.ts`, `lib/account-apps.ts`, `lib/app-gallery.ts`); the API's session is this app's cookie
  access/page.tsx              ← my access: roles and permissions (`getEffectiveAccess` from `@barrelsgd/auth/server`; `lib/permissions.ts` groups keys)
  rewards/page.tsx             ← rewards: venue check-in, streak, passport, achievements, stamp cards with redeem, trust badges (`components/rewards-panels.tsx`, `actions.ts`, `loading.tsx`)
  tickets/page.tsx             ← my Events tickets, read-only (the Events link only when `EVENTS_APP_URL` is set)
  welcome/work/page.tsx        ← step 3 of 4 of a new member of staff: this device (only where a passkey may be added), a password of at least 15 characters (`?way=password`) or "Not now, keep sending me codes". Goes straight on for somebody who has a way already, and whenever the settings cannot be read
  work/page.tsx                ← "Your work" (`GET /hr/me/work`, `/auth/access/me`): where the person works, whom to ask, what they can do in plain words (`lib/work-abilities.ts`, unknown keys are left out) and the apps that came with the job, at the address the API gives for this environment (`url`). `?new=1` is step 4 of 4, "You're set". Linked from Organisations
  organisations/page.tsx       ← where I work, then my memberships (`GET /organisations/mine`); "Manage rewards" only where `canManageRewards` does not get a 403
  organisations/accept/page.tsx ← emailed invitation link (`?token=`, no-referrer); a form posts the token in the body (`organisations/actions.ts`, ADR-0022)
  organisations/[organisationId]/rewards/page.tsx ← organisation rewards admin (owner/admin; `X-Barrels-Organisation` on every call): stamp cards, redemptions, venues, trails, achievements, challenges (`components/org-rewards/`, `lib/org-rewards*.ts`, `rewards/actions.ts`)
  organisations/[organisationId]/rewards/venues/[venueId]/code/page.tsx ← venue check-in code; `venue-code-display.tsx` polls `api/organisations/.../qr-token/route.ts` every 30 s (proxy only, `no-store`; the code is a short-lived secret: never in a URL, log or redirect)
  staff-access/actions.ts      ← "Request staff access" (`lib/account-user-api.ts`)
  notifications/page.tsx       ← notification preferences: server read of `GET /notifications/preferences` (`lib/notification-preferences-api.ts`), then a bell and an email switch per notification that save at once through the generated `useNotificationsUpdateNotificationPreferences` hook (`components/notification-preferences/`); urgent bells and always-emailed notifications are locked
  delete-account/page.tsx      ← delete my account: what is removed and what is kept (`lib/delete-account.ts`), opt-in erase of business contact records, typed `DELETE` confirmation (checked in the browser and in `delete-account/actions.ts`, a `useActionState` form); `DELETE /auth/users/me` through the generated `authDeleteUserMe`, then the cookie is cleared and the action redirects to `/account-deleted`
  your-data/page.tsx           ← Download your data (#2921): what the file holds and what it does not (`FactsList`), then `export-form.tsx` (client): two outline buttons, "Readable page (HTML)" and "File for another service (JSON)", that POST `/api/v1/auth/users/me/export` through the same-origin proxy and save the answer as a download; `actions.ts` `exportProofAction` gives the "Confirm it's you" needs (`lib/account-api-client.ts`); `lib/personal-export.ts` holds the path, the file name and the 429 wording
  account-deleted/page.tsx     ← public (in `proxy.ts`): "Your account is deleted", or with `?until=<date>` "Your account is closed", the final date and a link to auth `/restore` to restore or download data (#5140); reads nothing of the person
  auth/reauth/route.ts         ← POST: reads the posted `returnTo` once, kept only when it is an exact `REAUTH_RETURN_PATHS` entry (`lib/reauth.ts`: `/delete-account`, `/notifications`, `/security`), else `/delete-account`; ends every session, clears the cookie on the 303 and restarts sign-in with that `returnTo`. Not used for delete, email, password or two-step changes any more (#3083: they use the inline `components/confirm-its-you.tsx` through `components/confirm-gate.tsx`); it stays for the staff authenticator check, passkey removal and the notifications gate. If ending the sessions fails (anything but an ended session), it keeps the cookie and returns to that page with `?notice=sign-out-failed` (#2365), which each of the three pages shows. The form names the account it was drawn for: when another one is signed in, nothing ends and that page shows `?notice=account-changed`; auth then gets the same id through `/auth/start`, so it asks who is signing in when somebody else is signed in there. Used for `recent_sign_in_required` and for staff whose session lacks the authenticator check (#2366, `components/sign-in-again-form.tsx`)
  bookings/page.tsx            ← My bookings: Upcoming, Past and Cancelled tabs (?view=), grouped by day, server read; each row links to its manage page
  bookings/claim/page.tsx      ← claim past guest bookings by verified email (ADR-0058, #2225): server read of `GET /bookings/me/claimable` (`lib/claim-bookings-api.ts`), tick rows or "Claim all" (`claim-form.tsx`), server action `actions.ts` posts `POST /bookings/me/claim` through the generated client; one neutral sentence for every `not_claimable`; 403 `email_verification_required` links to auth `/verify-email`, 429 and 401 are explained, other failures throw to `error.tsx`; linked from My bookings
  signin/page.tsx              ← hand-off to auth: a server redirect to `/auth/start` (no page in between; the proxy answers a client fetch of `/signin` or `/auth/start` with a plain page, #2348, and still sends a signed-out visitor to `/signin`); only `sign_in=expired` renders, "Sign-in did not finish" with a retry
  auth/start|callback|logout   ← single sign-on (ADR-0017); auth's own links to `/auth/start` name their account, and `keepAppSession()` sends that person straight on when this app is already open for them
  api/[...path]/route.ts       ← same-origin proxy to /api/v1/* (session → bearer)
  api/health/route.ts
  error.tsx, global-error.tsx, not-found.tsx
```

## Header

`AccountShell` draws the shared header from `@barrelsgd/ui/components/shared-header` (brand `account`, `AccountLauncher`, and `AvatarMenu`, which is the shared `AccountMenu` with the theme choice); the lockup lives in `@barrelsgd/ui/components/barrels-lockup`. Do not draw a local header (ADR-0087, #3970).

## Finish your profile

`ProfileChecklist` (email, username, name, phone, address, photo; `src/lib/profile-checklist.ts`; home only, renders nothing when complete) reads `GET /auth/users/me/profile`; the API decides `name_is_placeholder`. The phone is a contact number (`user.contact_phone`), not the sign-in number; the UI says nothing about verification. Actions report failures with no typed value. States and copy: `docs/design/account.md`.

## My bookings (ADR-0058, slice 1)

- Three tabs, one list per load: Upcoming (`upcoming=true&cancelled=false`,
  soonest first), Past (`upcoming=false&cancelled=false`, newest first) and
  Cancelled (`cancelled=true`). The tab is `?view=upcoming|past|cancelled`
  (`src/lib/booking-tabs.ts`; anything else is Upcoming) and the page is
  `?page=` (`size=20`). A cancelled booking is listed under Cancelled only: the
  API applies the filter in SQL, so paging stays correct.
- Rows are grouped by the local day they start (`src/lib/booking-days.ts`,
  `BookingDayList`, a client leaf). The API's order is kept inside each group.
  Before hydration the days and times are UTC and the times say "UTC"; after
  hydration they switch to the viewer's zone. The API sends no timezone, so
  nothing is assumed.
- Each row's main action is `manage_url` (the booking's manage page on the
  bookings app: Reschedule, Cancel, Add to calendar), a signed link the API mints
  per row and that works until a week after the booking ends. The business page
  stays a second link. A row with no `manage_url` (the stored token was cleared
  or the link lapsed) shows only the business link.
- `BOOKINGS_APP_URL` (server env, `docs/env.md`; compose sets it on `web-account`)
  builds each business link, `src/lib/bookings-site.ts`.
- Empty states say what each tab holds and what to do (`BOOKING_TABS`). Each
  tab's list fails on its own.
- A first 401 redirects to sign-in once, with `reauth=1` in the return path. A
  401 that arrives with that marker shows the section's inline message and does
  not redirect again (no sign-in loop). Other 4xx show the inline message without
  a report; anything else is reported with `reportError(error, "account-my-bookings")`.
- `AccountPage` (title) inside `AccountShell` frames every inner page.

## Shell and theme (#2313)

- `AccountShell` (`components/account-shell.tsx`): header (upright cask and Barrels wordmark (`BarrelsLockup`) + "account", app launcher,
  `AvatarMenu` with Theme and sign-out), left `AccountNav` from `lg` (icon tile
  per section, filled active pill, Privacy/Terms/Help at the bottom), and an
  "Account home" link instead of a sidebar on phones (`backToHome`; off only on
  home). Sections live in `lib/account-sections.ts` (nav, phone card groups,
  search index, moved-link constants): `home` is `/`, `profile` is Personal info.
- Home search is client-side over `SEARCH_INDEX` (`lib/account-search.ts`).
- Theme: `ThemeProvider` in `layout.tsx` and `ThemeChoice` (`/appearance`) and
  `ThemeMenuItems` (avatar menu) from `@barrelsgd/ui` (next-themes, localStorage
  `theme`, default System).
- Icons come from `@barrelsgd/ui/lib/icons` (this app has no lucide dependency).
- `AccountPage` is async (reads the session unless `identity` is passed), so
  page tests mock `@/components/account-page`.

## Errors and telemetry

- Unexpected errors throw to `error.tsx` / `global-error.tsx`.
- The global error document opts out of device dark Barrels tokens. It
  replaces the root layout, which loads the saved theme.
- A caught failure that shows a fallback calls `reportError(error, "<area>")`
  from `src/lib/report-error.ts` (the photo read does; the proxy does for an
  unreachable auth service).
- No personal data in Sentry: the page never passes names or emails to it.

## Not built yet (follow-ups)

- Everything on the #2272 move list is built and `auth` redirects its old paths.
  Delete my account and notification preferences shipped in slice 4.
- Content-Security-Policy: this app enforces a nonce-based policy (`ENFORCED_APPS` and `NONCE_APPS` in `packages/ui/src/lib/content-security-policy.ts`, set per request in `src/proxy.ts`; `script-src` has `'nonce-<n>' 'strict-dynamic'`, no `'unsafe-inline'`, so every page renders dynamically; `style-src` keeps `'unsafe-inline'`; #2348), with the Report-Only header kept for reports. The root layout passes the nonce (`scriptNonceFromHeaders`) to `ThemeProvider`; never add an inline `<script>` without it. The proxy adds `no-transform` to `Cache-Control` so Cloudflare injects no un-nonced script (Email Obfuscation). `img-src` and `connect-src` list the API origins and the Spaces origin (`UPLOADED_IMAGES` and `OBJECT_STORE`, #1622). The enforcement depends on the deployed `STORAGE_ENDPOINT_URL` being `https://nyc3.digitaloceanspaces.com` (owner: the secret is not readable by agents). Do not add a third-party origin without listing it there; see `docs/security.md`.
- Go-live check (ADR-0057 step 5): the Better Stack monitor for
  `account.barrels.gd/api/health` is in `scripts/monitoring/betterstack.json`.
  The Cloudflare origin-secret rule for the `account` host
  (`scripts/production/cloudflare-origin-header.py --environment production
  --apply`, `docs/operations/cloudflare-proxy.md` step 3) is applied outside the
  repository; check it before relying on it.
- No "Join" prompt for this app: `join_prompt=False` in the API registry (#1335).

## Tests

`pnpm --filter @barrelsgd/web-account test` (vitest, jsdom, MSW). The upload
panel tests assert what is sent (method, URL, Content-Type) rather than re-parsing
jsdom file bodies. Run `pnpm exec tsc --noEmit -p apps/web/account` for types.

## Security pages (#2272, ADR-0057 step 2)

- Moved from `auth` unchanged in behaviour: the same API calls and checks
  (`/auth/users/me/security`, two-step set-up and activation, recovery codes,
  disable, session revoke, password change, email change with proof). The
  account app's own cookie (`account_session`) is read and cleared; no auth
  cookie is touched.
- Both filled turn-off buttons use the destructive foreground token so their
  labels stay readable in light and dark.
- Every sign-in step (verify email, Google connect) is a link built with
  `authPageUrl()` (`src/lib/auth-links.ts`), never a relative path, because
  those pages live on `auth.barrels.gd`. The "Sign in again with your code" step-up
  posts to `/auth/reauth` (`returnTo=/security`): a plain `/auth/start` would reuse
  the auth.barrels.gd session that skipped the authenticator check and loop (#2366).
- "Confirm it's you" (#3083): email change, password change and two-step set-up, turn-off and new recovery codes call the API with no proof typed; a 403 `recent_sign_in_required` becomes a `confirm` result (`GuardedResult` in `lib/security-types.ts`), the page shows `ConfirmItsYou` inline (`useConfirmGate`) and runs the change again once `POST /auth/users/me/confirm` accepts it. A password or email change keeps this device signed in and ends the other sessions. The email change is two steps in one action (`changeEmailAction`): a code is sent to the NEW address (`POST /auth/users/me/email-change/code`), and the address switches only when the code comes back with `PATCH /auth/users/me`; then it lands on `/security?notice=email-changed`.
- One password or two-step change at a time: the button that starts it is locked while the change runs or that
  box is open. Closing a two-step dialog, or leaving the page, ends the change that waits.
  If a change fails, the form shows its usual error and the person decides whether to try
  again; the page says it for a two-step change whose dialog was already closed. New
  recovery codes that arrive then stay behind "Show new codes". The
  new password is checked and taken when the confirmation is sent; its field is locked
  until the answer is there.
- Redirects after a change are fixed paths; Sign out everywhere ends every session on all devices and opens the
  auth signed-out page. None of them takes a path from user input.
- The shared components (`settings-rows.tsx`, `password-field.tsx`,
  `code-field.tsx`, `form-styles.ts`) are copies from `auth`; a copy is the
  pattern here until a shared UI package takes them.

## Moved from auth (#2272, ADR-0057 slice 2)

- Apps, access, rewards and tickets moved with the same behaviour and API calls.
  Each `auth` path answers 308 to the account path (`apps/web/auth/src/app/<path>/route.ts`).
- The signed-in home at `auth` `/` is now this app's `/`: the profile, the
  "Confirm your email" line (`/verify-email` on auth, through `authPageUrl`), the
  account details (username, member since), and the staff request. The name
  prompt that `auth` showed after sign-in was dropped: the "Your name" row of the
  checklist does the same job.
- Pages read the session with `requireSession(returnTo)` (`src/lib/session.ts`)
  and call the API with the session's own token. Server actions use
  `getSession()`; an expired session (401) goes to `/signin?sign_in=expired`.
- Apps: a person can leave any app shown here except this one. The API refuses
  `account` (403) and lists it with `can_leave` false, so leaving never ends the
  session that asks. The account app's own session may list, join and leave the
  other apps (ADR-0057; `apps/api/fastapi/src/auth/AGENTS.md`).
- Organisations (#2272 slice 3) moved with the same behaviour; the organisation
  rewards calls send this app's token with `X-Barrels-Organisation`, which the
  API admits through `session_app="account"` (`docs/api/app-session-safeguards.md`).
  An expired session goes to `/signin?sign_in=expired` with the page as `returnTo` (`lib/sign-in-path.ts`, through the shared return-path allowlist): the invitation action returns to `/organisations/accept?token=…`, the rewards actions to `/organisations/<id>/rewards` (#2320).
- Rewards outcomes stay fixed `?notice=` codes. Unknown codes show nothing
  (`Object.hasOwn` lookup, never a plain object key).

## Delete my account and notification preferences (#2272 slice 4)

- The API admits this app's token on `DELETE /auth/users/me` and
  `GET`/`PUT /notifications/preferences` (`OwnAccountUser`, so the
  privileged-MFA gate applies; `docs/api/app-session-safeguards.md`).
- Deletion is anonymisation (ADR-0058 section 7): the copy in
  `lib/delete-account.ts` follows `auth.service.delete_user`; change both together.
  The form names the account it was drawn for (`ACCOUNT_FIELD`), and the action
  deletes nothing when another one is signed in or none is named.
  A 403 (still employed, superuser, staff without their authenticator) shows the
  API's sentence; 401 asks for a fresh sign-in; anything else is reported as
  `account-delete`. The API ends every session and sends a last email.
- The API needs a sign-in from the last 10 minutes (403 `recent_sign_in_required`).
  `/auth/start` alone cannot satisfy it: a handoff from a live auth.barrels.gd
  session keeps that session's original sign-in time. So "Sign in again" posts to
  `/auth/reauth`, which ends every session first.
- After the API has deleted the account, a failure to clear the cookie is reported
  (`account-delete-cookie`) and the redirect still happens: never "could not be
  deleted" for an account that is gone.
- A 403 on the preferences read is the privileged-MFA gate: `mfa_enrolment_required`
  links to Security; any other 403 posts to `/auth/reauth` (every session ends, so the
  next sign-in asks for the authenticator; #2366). Other 4xx keep `/auth/start`.
- Preference errors never show the API's wording (`lib/notification-preferences.ts`);
  only 5xx and network failures are reported (`account-notification-preferences`).

- **30 days to restore (#5140):** the page asks `GET /auth/users/me/deletion-terms`
  (`lib/deletion-terms.ts`). Above 0 days it adds "What happens first"
  (`closingFacts`, follows `auth/closures.py`) and says how long it can be undone; at 0,
  on a 404 from an older API or when the lookup fails it keeps to "It cannot be
  undone". The final date comes from the answer to the deletion, not from the page.

## Download your data (#2921)

- Found from the Data & privacy card on home and from `/delete-account` ("Want a
  copy first? Download your data."). Signed-out visitors are sent to sign in.
- The page says what the file holds and what it does not, and whom to ask. It
  reads no data itself: the copy lists are static text that follows the API's
  `NOT_INCLUDED` and the sections of `personal_data` (change both together;
  `tests/auth/test_personal_export_map.py` in the API compares them).
  Ended roles show their end date. Removed staff roles without dates are missing.
- The buttons POST `/api/v1/auth/users/me/export` with `{format}` through the
  same-origin proxy, which adds the token; the browser never sees it and no GET
  address makes a file. The answer keeps the API's `Content-Disposition`,
  `Cache-Control: no-store` and `nosniff`; the browser saves the blob and lets go
  of it after ten seconds. Nothing of the body is logged, reported or kept.
- 403 `recent_sign_in_required`: the inline "Confirm it's you" (`ConfirmItsYou`,
  the same as deleting the account) and then the file that was asked for. A 429
  explains both limits (20 requests an hour and five downloads a day) and when to try again
  (from `Retry-After`). A staff account that needs two-step sign-in (the API's
  two sentences about it) gets a sentence and, for a sign-in that skipped the authenticator, the sign-in-again form on this page (`SignInAgainForm`, back to `/your-data`, one of `REAUTH_RETURN_PATHS`), or a link to the setup in Security when there is no authenticator; nothing is reported. A
  sign-in that ended, also during the lookup below, is named as that. Any other
  failure, also another 403: one sentence and `reportError(error, "account-export")`, with no value
  from the response.
- While a file is made the pressed button says "Making your file…" and both
  buttons are `aria-disabled` (not `disabled`, so the focus stays put); a second
  press sends nothing. Both are locked too while "Confirm it's you" is being checked
  (`onCheck` / `onAnswer`), so two presses cannot spend two of the five downloads.
  The account search finds the page for "download" and "data", above the delete page. Success is a `role="status"` line.
- The proof lookup (`confirmProofNeeds`) is in `lib/account-api-client.ts`,
  shared with deleting the account. It answers `signed-out` for a 401.
- The person gets a mail for each download (the API's security notice), and the page
  says so.

## Cloudflare Workers (ADR-0073, #2654)

Additive and off: `wrangler.jsonc`, `open-next.config.ts` and `scripts/build-for-workers.mjs` build a Worker (`pnpm run build:cf`, `preview:cf`) deployed by `.github/workflows/deploy-account-workers.yml`; Docker `web-account` stays the live service until the owner cuts the domain over. Workers observability stays off: an invitation token travels in `/signin?returnTo=`. Runbook: `docs/operations/account-on-workers.md`. Detect Workers with `isCloudflareWorker()` (`src/lib/runtime.ts`; true on workerd's user agent or `BARRELS_RUNTIME=workers`); server code must not use Node APIs workerd lacks.

- Theme: follows the device (light or dark by `prefers-color-scheme`); check both light and dark before you finish (#2506).
