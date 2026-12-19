# account (`@barrelsgd/web-account`) — agent context

Port **3018**. A person's Barrels account at `account.barrels.gd` (ADR-0057): the profile (name, email, profile photo, account details, staff request), security (two-step sign-in, recovery codes, sign-in methods, email, password), sessions, my apps, my access (roles and permissions), rewards, tickets, my organisations and the organisation rewards admin. Sign-in stays on `auth.barrels.gd` (`apps/web/auth`): this app never shows a sign-in form (the Security page asks for a new password and an emailed confirmation code, never a sign-in one).

This file holds the rules in short form. How each page works (route map, profile and onboarding, bookings, security pages, moved pages, delete account) is in [`docs/web/account-reference.md`](../../../docs/web/account-reference.md): read the section for the area you change before editing it, and update it in the same PR.

## Invariants

- Single sign-on (ADR-0017): `/auth/start` hands off to `auth.barrels.gd`, `/auth/callback` redeems the one-use code with `ACCOUNT_SSO_CLIENT_SECRET`, `/auth/logout-all` (the avatar menu's "Sign out") ends every Barrels app's session and lands on auth's "signed out of your Barrels account" page (`all=1`); `/auth/logout` ends this app's session only. Registry key `account` (`apps/api/fastapi/src/auth/apps.py`). The callback returns 503 while the secret is empty. The account app asks no "Join" question: its default role is granted on first sign-in (#1335).
- The session is a host-only `ACCOUNT_SESSION_COOKIE_NAME` cookie (`account_session`). `src/lib/session.ts` exchanges it for an app-scoped access token on the server; FastAPI checks the token on every call.
- `src/proxy.ts` is closed by default: only `/signin`, `/auth/*` and `/api/*` pass without a cookie. Every page needs a session.
- The browser calls `/api/v1/*` on this host. `src/app/api/[...path]/route.ts` checks the Origin on writes, exchanges the cookie for a bearer token and forwards to FastAPI. Only `/api/v1/` paths are forwarded; the body is read with a 6 MB cap; redirects (the 307 for a photo) pass through and are never followed.
- Photos are shown with a plain `<img>` (through `profilePhotoSrc`, which adds `size=256` and a `v=<version>` cache-buster), never `next/image`. The format (JPEG, PNG, WebP) and the 5 MB limit are checked in the browser before any request; the API decides the real format and dimensions from the bytes. `profile-photo-error.ts` shows the API's `detail` only for 413, 415, 422 and 503, and only when it is a string; 401/403 ask for a fresh sign-in.
- `AccountShell` draws the shared header from `@barrelsgd/ui/components/shared-header`. Do not draw a local header (ADR-0087, #3970).
- The date of birth is never reported. Actions report failures with no typed value; nothing typed is reported. `ProfileChecklist` reads `GET /auth/users/me/profile`; the API decides `name_is_placeholder`.
- `auth/reauth` (POST): reads the posted `returnTo` once, kept only when it is an exact `REAUTH_RETURN_PATHS` entry (`lib/reauth.ts`: `/delete-account`, `/notifications`, `/security`), else `/delete-account`; ends every session, clears the cookie on the 303 and restarts sign-in with that `returnTo`. If ending the sessions fails (anything but a 401), it keeps the cookie and returns to that page with `?notice=sign-out-failed` (#2365). Used for `recent_sign_in_required` and for staff whose session lacks the authenticator check (#2366).
- A first 401 redirects to sign-in once, with `reauth=1` in the return path. A 401 that arrives with that marker shows the section's inline message and does not redirect again (no sign-in loop). Other 4xx show the inline message without a report.
- Venue check-in code: `venue-code-display.tsx` polls `api/organisations/.../qr-token/route.ts` every 30 s (proxy only, `no-store`; the code is a short-lived secret: never in a URL, log or redirect).
- Organisation invitation link (`?token=`, no-referrer); a form posts the token in the body (`organisations/actions.ts`, ADR-0022).
- Passkeys: a `recent_sign_in_required`/`two_step_session_required` 403 on remove shows `SignInAgainForm` (`/auth/reauth`, back to `/security`), never the inline confirm, because the API ignores that proof for passkeys.
- Every sign-in step (verify email, Google connect) is a link built with `authPageUrl()` (`src/lib/auth-links.ts`), never a relative path, because those pages live on `auth.barrels.gd`. The "Sign in again with your code" step-up posts to `/auth/reauth` (`returnTo=/security`): a plain `/auth/start` would reuse the auth.barrels.gd session that skipped the authenticator check and loop (#2366).
- "Confirm it's you" (#3083): a 403 `recent_sign_in_required` becomes a `confirm` result (`GuardedResult` in `lib/security-types.ts`), the page shows `ConfirmItsYou` inline (`useConfirmGate`) and runs the change again once `POST /auth/users/me/confirm` accepts it. A password or email change keeps this device signed in and ends the other sessions.
- Redirects after a change are fixed paths; sign out everywhere ends every app through the auth signed-out page. None of them takes a path from user input.
- Apps: a person can leave any app shown here except this one. The API refuses `account` (403) and lists it with `can_leave` false, so leaving never ends the session that asks.
- Organisation rewards calls send this app's token with `X-Barrels-Organisation`, which the API admits through `session_app="account"` (`docs/api/app-session-safeguards.md`). An expired session goes to `/signin?sign_in=expired` with the page as `returnTo` (`lib/sign-in-path.ts`, through the shared return-path allowlist).
- Rewards outcomes stay fixed `?notice=` codes. Unknown codes show nothing (`Object.hasOwn` lookup, never a plain object key).
- Deletion is anonymisation (ADR-0058 section 7): the copy in `lib/delete-account.ts` follows `auth.service.delete_user`; change both together. A 403 (still employed, superuser, staff without their authenticator) shows the API's sentence; 401 asks for a fresh sign-in. The API needs a sign-in from the last 10 minutes (403 `recent_sign_in_required`); `/auth/start` alone cannot satisfy it, so "Sign in again" posts to `/auth/reauth`, which ends every session first. After the API has deleted the account, a failure to clear the cookie is reported (`account-delete-cookie`) and the redirect still happens: never "could not be deleted" for an account that is gone.
- A 403 on the preferences read is the privileged-MFA gate: `mfa_enrolment_required` links to Security; any other 403 posts to `/auth/reauth`. Preference errors never show the API's wording (`lib/notification-preferences.ts`).
- No personal data in Sentry: the page never passes names or emails to it. A caught failure that shows a fallback calls `reportError(error, "<area>")` from `src/lib/report-error.ts`. Unexpected errors throw to `error.tsx` / `global-error.tsx`.
- Content-Security-Policy: this app enforces a nonce-based policy (`ENFORCED_APPS` and `NONCE_APPS` in `packages/ui/src/lib/content-security-policy.ts`, set per request in `src/proxy.ts`; `script-src` has `'nonce-<n>' 'strict-dynamic'`, no `'unsafe-inline'`, so every page renders dynamically; `style-src` keeps `'unsafe-inline'`; #2348), with the Report-Only header kept for reports. The root layout passes the nonce (`scriptNonceFromHeaders`) to `ThemeProvider`; never add an inline `<script>` without it. The proxy adds `no-transform` to `Cache-Control` so Cloudflare injects no un-nonced script (Email Obfuscation). `img-src` and `connect-src` list the API origins and the Spaces origin (`UPLOADED_IMAGES` and `OBJECT_STORE`, #1622). Do not add a third-party origin without listing it there; see `docs/security.md`.
- Cloudflare Workers (ADR-0073, #2654): Workers observability stays off: an invitation token travels in `/signin?returnTo=`. Server code must not use Node APIs workerd lacks.
- Theme: follows the device (light or dark by `prefers-color-scheme`); check both light and dark before you finish (#2506). Icons come from `@barrelsgd/ui/lib/icons`.

## Read before you change

| Area | Reference section |
| --- | --- |
| Sign-in, session, proxy, browser-to-API calls | Auth pattern; Browser-to-API calls |
| Profile photo, details, username, date of birth, address, onboarding | Profile photo; Routes; Finish your profile |
| Home, search, shell, theme | Routes; Shell and theme (#2313); Header |
| Security, passkeys, sessions, password, email | Routes; Security pages (#2272) |
| Apps, access, rewards, tickets, organisations | Routes; Moved from auth |
| My bookings and claim | My bookings (ADR-0058, slice 1); Routes |
| Delete account, notifications | Delete my account and notification preferences |
| Errors, CSP, monitor, tests | Errors and telemetry; Not built yet (follow-ups); Tests |
| Workers | Cloudflare Workers |
