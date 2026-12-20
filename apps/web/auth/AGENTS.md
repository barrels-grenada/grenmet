# auth (`@barrelsgd/web-auth`) — agent context

Port **3000**. The sole sign-in/sign-up hub for the entire monorepo. Every other app redirects here for authentication. Does not handle any domain logic, only auth flows. It integrates directly with FastAPI's auth endpoints (all under `/api/v1/auth/`).

This file holds the rules in short form. How each route and flow works (route map, passwordless sign-in, agreement line, sign-out landings, passkeys, newsletter box) is in [`docs/web/auth-reference.md`](../../../docs/web/auth-reference.md): read the section for the area you change before editing it, and update it in the same PR.

## Invariants

- `AUTH_ALLOWED_RETURN_HOSTS` controls which hosts are valid redirect targets after sign-in. Never redirect to an unvalidated host — always go through `getSafeLocalReturnTo()`.
- `buildSharedSignInUrl()` from `@barrelsgd/auth/server` is what other apps use to redirect here. Do not construct the URL manually.
- The account session lives in a host-only `AUTH_SESSION_COOKIE_NAME` cookie (`auth_session`). Other apps never read it; they get their own session through `/continue` (ADR-0017). Signing out here signs out of every app.
- Moved account paths answer 308 to `accountPageUrl()` (`src/lib/account-links.ts`, the only way auth builds a link to them; a fixed path list, with organisation and venue ids checked by `isOrganisationPathId` first, else 404), keeping the query string. Without a known account host, or while account sign-in is not configured (`ACCOUNT_SSO_ENABLED`, `accountSsoEnabled()` in `account-links.ts`; the deploy compose sets it only when the account secret is set, auth never reads the secret, #2307), they answer 503 with no redirect, and the signed-in home keeps the visitor on auth.
- `POST /api/email/render` is called **only by FastAPI** (not by browsers) to render React Email templates to HTML. Protected by `EMAIL_RENDER_SECRET` header.
- One first screen for a new and a returning person (owner decision 26 Nov 2026). Nothing on it (wording, steps, button names) may depend on whether the address has an account. There is no password at sign-up and no confirm field anywhere in sign-up, activation or verify-email.
- The button is the agreement (#3419, owner decision 10 Dec 2026): the email step's button reads "Continue" and Google's "Continue with Google", on the first screen one `AgreementLine` sits below both buttons (a lone `GoogleSignInLink` or the code-only `/code` page carries its own; "By continuing, you agree to the Terms and acknowledge the Privacy Notice"; Terms and Privacy Notice links, underlined, new tab) no tick box; continuing is the agreement (#3444). `lib/terms.ts` holds only the page addresses: the versions are read from the API (`lib/terms-versions.ts`) when the button is pressed and sent with the code request and the Google start; the Agree screen posts back what the API returned. `/continue` is exempt for the account app, and `/agree` links to account deletion. Marketing opt-in is separate and unticked. A failed terms lookup never blocks sign-in.
- Verification: a code sign-in confirms the email, so passwordless sign-in IS the verification.
- `/signed-out`: Never send the this-phone action to `all=1`. `all=1` is sent only when `logoutAllSessions` succeeded; with no session cookie or a failed call the redirect drops `all=1`. `done=phone` (only that exact value; `signOutThisDeviceAction` always redirects there, ignoring any form `returnTo`).
- `/continue`: `prompt=login` never issues a code on the live session: "Sign in again" ends this browser's account session and returns without the prompt. A public client also carries `code_challenge`, `code_challenge_method=S256` and `redirect_uri` through sign-in (ADR-0086). The "Continue as" marker is a UI step, not a security boundary (the code is bound to the app's PKCE challenge and registered return address); "Use another account" ends this browser's account session only.
- `second-step`: the passkey second step of an account session (ADR-0082 decision 6, #3095): a passkey (options, `startAuthentication`, verify through server actions; ceremony token in a server-only `__Host-second_step_ceremony` cookie (`second-step/actions.ts`), used up by the first verify) or a saved recovery code, then back to a local `returnTo` only.
- `step-up`: approves a passkey step-up for an admin session (ADR-0082 decision 6, #3095): request id from the `#request=` fragment, names the app and action, runs the ceremony through server actions (ceremony token in a server-only `__Host-step_up_ceremony` cookie (`step-up/actions.ts`)), returns to the address the API stored.
- Passkeys (ADR-0082, #3093): ceremony tokens live in the `__Host-passkey_sign_in` and `__Host-passkey_register` cookies, set and cleared only by `app/passkeys/actions.ts`; the routes are called through `authApiFetch` with the api-client schemas.
- Redis (production requirement): the emailed-code send cap and login lockout count in Redis (`REDIS_URL`). Unset, both fail open and nothing is limited. Confirm production sets it before relying on these limits.
- Turnstile on the code start step (#959): `NEXT_PUBLIC_AUTH_TURNSTILE_SITE_KEY`, off when empty (docs/env.md).
- Continue link and newsletter box (#3976): `emailCodeAction` sends `newsletter_opt_in` only when ticked, and a `browser_nonce` from `lib/code-link-cookies.ts` (host cookie `code_browser`, 10 minutes, also `code_return_to`). `/code/link?token=` only shows a Continue button; `linkSignInAction` posts the token and the cookie value, so another device gets "open this on the device you started on" and nothing is spent. `/newsletter/confirm?token=` only shows the address and a "Confirm subscription" button (opening it subscribes nobody; the button is the POST). Cookies are `__Host-` in production; both pages send `no-referrer`. Never log or report a token.
- `superuser-invite`: token read from the #fragment in the browser, POST body only, no-referrer (ADR-0059).
- Signed-out pages never list other organisations' apps: `AuthShell` takes a `sidebar` only on signed-in account pages. In `components/front-door-apps.tsx`, only Barrels products have an entry: a GAA or GMS app, an unknown name or no app shows neither the app icon tile nor the "One Barrels account for" row, because signed-out pages never advertise other organisations' apps.
- Host cookies (#3133): the Google `google_binding`, `google_challenge`, `google_return` and the reset `auth_reset_return` cookies are `__Host-` in production through `lib/host-cookie.ts` (bare name on http dev). Never read a bare Google cookie: a sibling subdomain could plant it.
- A page-level form that submits only through `onSubmit` (`SignUpForm`, `change-password-form`) disables its submit until `useHydrated()` (`src/lib/use-hydrated.ts`) is true; before hydration a native submit would be a GET that puts passwords and personal data in the URL. Keep typed values after a refusal (rules: `docs/agents/extended-rules.md`, Form patterns).
- CSP: this app enforces a nonce-based policy (`ENFORCED_APPS` and `NONCE_APPS` in `packages/ui/src/lib/content-security-policy.ts`, set per request in `src/proxy.ts`; `script-src` has `'nonce-<n>' 'strict-dynamic'`, no `'unsafe-inline'`, so every page renders dynamically; #2348). The root layout passes the nonce (`scriptNonceFromHeaders`) to the theme script; never add an inline `<script>` without it (the proxy adds `no-transform` to `Cache-Control` so Cloudflare injects none, such as Email Obfuscation), and load third-party scripts from bundled code (Turnstile does). Rollback: remove the app from `ENFORCED_APPS`.
- Browser error monitoring loads late (#2718): browser code never imports `@sentry/nextjs`; it calls `captureClientException` from `src/lib/client-error-monitor.ts`. Server code keeps `@/lib/report-error`.
- Look: the Barrels platform (decided 2026-11-15). Shared Barrels tokens from the generated block in `globals.css` (kept in step by `pnpm design-system:sync`), Inter, navy `primary` for the one main action. No `--gm-*` tokens. Fields are 16px on phones and links keep a 44px tap target.
- Theme: follows the device (light or dark by `prefers-color-scheme`); check both light and dark before you finish (#2506).

## Read before you change

| Area | Reference section |
| --- | --- |
| Session helpers, auth config, return-to, server actions | Auth pattern |
| Pages and 308 redirects | Routes |
| Email render | Email render endpoint |
| `EmailCodeForm`, agreement line, passkeys, sign-out landings, `/continue` | Passwordless sign-up and sign-in |
| Continue link, newsletter confirm | Continue link and newsletter box (#3976) |
| CSP, error monitoring, e2e, `first-load-js` budget | Key conventions |
| Host cookies | end of the reference |

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
