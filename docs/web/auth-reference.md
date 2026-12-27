# Auth app reference

**Status:** Active reference  
**Owner:** Barrels Grenada engineering  
**Last updated:** 2026-12-19

How the sign-in app works, moved unchanged out of `apps/web/auth/AGENTS.md` so agents load it only when they work on that area. The AGENTS.md file keeps the rules in short form and says which section to read. Paths without a folder are under `apps/web/auth/`. Keep this file current in the PR that changes the behaviour.

Port **3000**. The sole sign-in/sign-up hub for the entire monorepo. Every other app redirects here for authentication. Does not handle any domain logic — only auth flows.

## Auth pattern

This IS the auth app — it does not delegate to itself. It integrates directly with FastAPI's auth endpoints (all under `/api/v1/auth/`).

- Session helpers: `src/lib/session.ts` — `createSession`, cookie read/write
- Auth config: `src/lib/auth-config.ts`
- Return-to logic: `src/lib/return-to.ts` — `getSafeLocalReturnTo`, validates redirect targets
- Server actions: `src/app/actions.ts` + `src/app/actions-types.ts`

## Routes

```text
src/app/
  page.tsx                        ← "Sign in or create an account": email, Continue, Google; `?method=password` (or a reauth step) shows the password form. A signed-in visitor with no `returnTo` is sent to the account home (ADR-0057, #2272); with a `returnTo` they go there
  agree/page.tsx                  ← the one "Agree" screen after a new Terms or Privacy Notice version (#3419); plain form post (works with scripts off), shown by `/` and `/continue` through `lib/terms-api.ts` `agreeDestination`; a failed lookup never blocks sign-in
  signup/page.tsx                 ← redirects to `/`, keeping `app` and `returnTo`
  forgot-password/page.tsx        ← keeps `returnTo` in a cookie (`lib/reset-return.ts`)
  reset-password/page.tsx         ← one password field; signs in after reset (#3085)
  code/page.tsx                   ← sign in with an emailed one-time code (account session)
  superuser-invite/page.tsx       ← accept a Barrels superuser invitation: token read from the #fragment in the browser, POST body only, no-referrer (ADR-0059)
  continue/page.tsx               ← single sign-on into another app (ADR-0017; a public client also carries `code_challenge`, `code_challenge_method=S256` and `redirect_uri` through sign-in, ADR-0086; `prompt=login` never issues a code on the live session: "Sign in again" ends this browser's account session and returns without the prompt): hand off, staff access request, or "no access"; no "Join <app>?" for self-service apps (#3081)
  second-step/page.tsx            ← the passkey second step of an account session (ADR-0082 decision 6, #3095): `/continue` links here when a handoff needs two-step and the person has no authenticator app; a passkey (options, `startAuthentication`, verify through server actions; ceremony token in a server-only `__Host-` cookie, used up by the first verify) or a saved recovery code, then back to a local `returnTo` only
  step-up/page.tsx                ← approves a passkey step-up for an admin session (ADR-0082 decision 6, #3095): request id from the `#request=` fragment, names the app and action, runs the ceremony through server actions (ceremony token in a server-only cookie), returns to the address the API stored
  password/route.ts, security/route.ts, sessions/route.ts, access/route.ts, apps/route.ts, rewards/route.ts, tickets/route.ts, organisations/route.ts, organisations/accept/route.ts, organisations/[organisationId]/rewards/route.ts, organisations/[organisationId]/rewards/venues/[venueId]/code/route.ts  ← moved to the account app (ADR-0057, #2272): each answers 308 to `accountPageUrl()` (`src/lib/account-links.ts`, the only way auth builds a link to them; a fixed path list, with organisation and venue ids checked by `isOrganisationPathId` first, else 404), keeping the query string (the emailed invitation `?token=` still works). Without a known account host, or while account sign-in is not configured (`ACCOUNT_SSO_ENABLED`, `accountSsoEnabled()` in `account-links.ts`; the deploy compose sets it only when the account secret is set, auth never reads the secret, #2307), they answer 503 with no redirect, and the signed-in home keeps the visitor on auth. The account pages live in `apps/web/account`.
  api/email/render/route.ts       ← internal endpoint: FastAPI calls this to render email templates
  api/health/route.ts
```

If `/step-up` cannot load the request, it asks the person to start again from the admin console.

## Email render endpoint

`POST /api/email/render` is called **only by FastAPI** (not by browsers) to render React Email templates to HTML. Protected by `EMAIL_RENDER_SECRET` header. Uses `@barrelsgd/email-templates` package.

## Passwordless sign-up and sign-in

For GMS Pro (`gmsdash`) only, both sign-in methods link to public warnings on the weather website. The link uses `GMS_APP_URL` first and, without it, the weather address from the app catalogue. It carries no sign-in details.

- One first screen for a new and a returning person (owner decision 26 Nov 2026): `EmailCodeForm` asks for one email, then the 6-digit code. The code creates the account on first use, verifies the email and signs the person in, then returns to `returnTo`. Nothing on it (wording, steps, button names) may depend on whether the address has an account. There is no password at sign-up and no confirm field anywhere in sign-up, activation or verify-email.
- The button is the agreement (#3419, owner decision 10 Dec 2026): the email step's button reads "Continue" and Google's "Continue with Google", on the first screen one `AgreementLine` sits below both buttons (a lone `GoogleSignInLink` or the code-only `/code` page carries its own; 15 Dec 2026; "By continuing, you agree to the Terms and acknowledge the Privacy Notice"; Terms and Privacy Notice links, underlined, new tab) no tick box; continuing is the agreement (#3444). The code step's button stays "Continue". `lib/terms.ts` holds only the page addresses: the versions are read from the API (`lib/terms-versions.ts`) when the button is pressed and sent with the code request and the Google start; the Agree screen posts back what the API returned. `/continue` is exempt for the account app, and `/agree` links to account deletion. Marketing opt-in is separate and unticked.
- Under the form: "Continue with Google", then the "More ways to sign in" disclosure (`MoreWaysToSignIn`) holding the password link. The password form is `/?method=password`, which links back with "Email me a code instead". It has no "create an account" link, and on every sign-in screen the app name follows a `/continue` `returnTo` before `?app=`. The code field (`CodeField`) strips spaces and dashes from a pasted code and, with `submitOnComplete`, submits on the sixth digit. The code step offers "Send a new code" (after `EMAIL_CODE_RESEND_SECONDS`, 60 s, mirroring the API's per-mailbox cooldown in `lockout.py`; the API's reply carries no retry time) and "Use a different email". Existing password accounts are unchanged.
- A sign-in for a Barrels app that has an icon (`components/front-door-apps.tsx`, keyed by registry key; ADR-0086, #3754) shows the app's icon tile with "You are signing in to <app> with your Barrels account." above the heading and the heading then stays "Sign in or create an account" (the tile names the app once) and a row "One Barrels account for" (the other listed Barrels apps, no links) under the form, on both the code and password screens. Only Barrels products have an entry: a GAA or GMS app, an unknown name or no app shows neither, because signed-out pages never advertise other organisations' apps. Add the entry here when a new Barrels app gets the front door.
- `/signed-out` has three landings. Default: "You signed out of <app>" with "Sign out of all apps" (returns `all=1`). `all=1` with no live account session: "You're signed out of your Barrels account" ("We ended your Barrels sessions everywhere"), sent only when `logoutAllSessions` succeeded (`signOutAction`, and an app's `logout-all`); with no session cookie or a failed call the redirect drops `all=1` and lands on the plain "You're signed out" page, which says other devices or apps may still be signed in and to sign in again and choose "Sign out of all apps". `done=phone` (only that exact value; `signOutThisDeviceAction` always redirects there, ignoring any form `returnTo`): "You're signed out of Barrels on this phone", which says apps already open on the phone and other devices stay signed in. Never send the this-phone action to `all=1`.
- `/continue` for an everyday phone app (`continueAs` in `front-door-apps.tsx`: Shop Keeper, Salesbus, Janitor, Bus; PKCE requests only) shows "Continue as <name>" and "Use another account" instead of handing a code over silently (ADR-0086, #3755). The button returns with `continue=1` and the hand-off runs with every usual check; the marker is a UI step, not a security boundary (the code is bound to the app's PKCE challenge and registered return address). `prompt=login` still shows only "Sign in again", and the scanner, staff and web apps are unchanged. "Use another account" ends this browser's account session only.
- `/` with `ask=1` and a session shows the same question (`WhoIsSigningIn`). The sign-in actions of `/` (`askWhenSomeoneIsSignedIn` in `lib/signed-in-person.ts`) send there when a session already exists and the typed address is not the session's; the same address goes on without a question. `reauth=1` and `/code` keep their form. A "Continue as" answer counts only for the account it named.
- The optional name is asked on the account page after sign-in (`NamePrompt`, `saveNameAction`), never at sign-up. The unverified-email banner (`VerifyBanner`) is non-blocking.
- Security shows a Password row; "Add a password" opens `/verify-email`, which sends the password-setup link (`/auth/password/setup`).
- Verification: a code sign-in confirms the email, so passwordless sign-in IS the verification. Password accounts can still send a confirmation link.

Redis (production requirement): the emailed-code send cap and login lockout count in Redis (`REDIS_URL`). Unset, both fail open and nothing is limited. Confirm production sets it before relying on these limits.

Turnstile on the code start step (#959): `NEXT_PUBLIC_AUTH_TURNSTILE_SITE_KEY`, off when empty (docs/env.md). Passkey UI: the staff second step (`/second-step`) and the admin step-up approval page (`/step-up`). Passkeys (ADR-0082, #3093): `/` and `/code` show "Sign in with a passkey" (and email-box autofill) only on a browser that can do passkeys when the API flag is on; `/passkeys/new` is the one-time "Use Face ID or fingerprint" prompt after a code sign-in (offer marker `passkey_offer`, 90 days, no passkey on the account). Ceremony tokens live in the `__Host-passkey_sign_in` and `__Host-passkey_register` cookies, set and cleared only by `app/passkeys/actions.ts`; the routes are called through `authApiFetch` with the api-client schemas.

## Continue link and newsletter box (#3976)

- The email step has an unticked "Send me the Barrels newsletter" box; `emailCodeAction` sends `newsletter_opt_in` only when ticked, and a `browser_nonce` from `lib/code-link-cookies.ts` (host cookie `code_browser`, 10 minutes, also `code_return_to`). `/code/link?token=` only shows a Continue button; `linkSignInAction` posts the token and the cookie value, so another device gets "open this on the device you started on" and nothing is spent. Plain forms, work with scripts off. `/newsletter/confirm?token=` only shows the address and a "Confirm subscription" button (opening it subscribes nobody; the button is the POST), then `/newsletter/confirm/done` offers "Create your Barrels account" (front door, address filled in). Cookies are `__Host-` in production; both pages send `no-referrer`. Never log or report a token.

## Key conventions

- Look: the Barrels platform (decided 2026-11-15). Shared Barrels tokens from the generated block in `globals.css` (kept in step by `pnpm design-system:sync`), Inter, navy `primary` for the one main action. No `--gm-*` tokens. Signed-out pages never list other organisations' apps: `AuthShell` takes a `sidebar` only on signed-in account pages. Fields are 16px on phones and links keep a 44px tap target.
- A page-level form that submits only through `onSubmit` (`SignUpForm`, `change-password-form`) disables its submit until `useHydrated()` (`src/lib/use-hydrated.ts`) is true; before hydration a native submit would be a GET that puts passwords and personal data in the URL. Keep typed values after a refusal (rules: `docs/agents/extended-rules.md`, Form patterns).
- `AUTH_ALLOWED_RETURN_HOSTS` controls which hosts are valid redirect targets after sign-in. Never redirect to an unvalidated host — always go through `getSafeLocalReturnTo()`.
- `buildSharedSignInUrl()` from `@barrelsgd/auth/server` is what other apps use to redirect here. Do not construct the URL manually.
- The account session lives in a host-only `AUTH_SESSION_COOKIE_NAME` cookie (`auth_session`). Other apps never read it; they get their own session through `/continue` (ADR-0017). Signing out here signs out of every app.
- CSP: this app enforces a nonce-based policy (`ENFORCED_APPS` and `NONCE_APPS` in `packages/ui/src/lib/content-security-policy.ts`, set per request in `src/proxy.ts`; `script-src` has `'nonce-<n>' 'strict-dynamic'`, no `'unsafe-inline'`, so every page renders dynamically; #2348). The root layout passes the nonce (`scriptNonceFromHeaders`) to the theme script; never add an inline `<script>` without it (the proxy adds `no-transform` to `Cache-Control` so Cloudflare injects none, such as Email Obfuscation), and load third-party scripts from bundled code (Turnstile does). Rollback: remove the app from `ENFORCED_APPS`.
- Browser error monitoring loads late (#2718): browser code never imports `@sentry/nextjs`; it calls `captureClientException` from `src/lib/client-error-monitor.ts`, which (wired by `@barrelsgd/ui/lib/client-error-monitor`, shared with bookings) buffers until the SDK has loaded (idle, first interaction or first error) through the one dynamic import of `src/lib/sentry-browser-sdk.ts`; `e2e/error-monitoring.spec.ts` proves it in a browser. Server code keeps `@/lib/report-error`. `node scripts/first-load-js.mjs --report` (after a production build; also run by the Dockerfile) fails when the sign-in page's first-page JavaScript passes `first-load-js-budget.json` or contains the SDK.

- Playwright smoke tests live in `e2e/` (`sign-in.spec.ts`); run them with `pnpm --filter @barrelsgd/web-auth test:e2e` (its config starts the dev server). They sign in as the API's seeded first superuser (`admin@example.com`, the local placeholder password), so they need the API with its local seed; the `Browser journeys` workflow runs them on every pull request into `dev`. The repo-wide `pnpm e2e` covers only gms and gaa-admin.
- Auth journeys default to localhost ports 3000 and 3018. To run alongside a preview, export `E2E_AUTH_PORT=3400` and `E2E_ACCOUNT_PORT=3418` before running Playwright. Either override makes Playwright start both of its own listeners. Start the disposable journey API with the matching `AUTH_FRONTEND_URL=http://localhost:3400` and `ACCOUNT_APP_URL=http://localhost:3418` for Auth links and the Account handoff. Keep the existing journey API and Mailpit setup.

## Key dependencies

- `@barrelsgd/email-templates` — React Email templates for password reset etc.
- `posthog-node` — server-side PostHog analytics

Host cookies (#3133): the Google `google_binding`, `google_challenge`, `google_return` and the reset `auth_reset_return` cookies are `__Host-` in production through `lib/host-cookie.ts` (bare name on http dev). Never read a bare Google cookie: a sibling subdomain could plant it.

- Theme: follows the device (light or dark by `prefers-color-scheme`); check both light and dark before you finish (#2506).
