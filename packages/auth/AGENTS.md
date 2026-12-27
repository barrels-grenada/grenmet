# @barrelsgd/auth — agent context

Agent rules for working with the shared auth package. For the full API reference (all functions, types, examples), read `packages/auth/README.md`.

## Two entry points — hard boundary

| Import                   | Runtime          | Use for                                                                 |
| ------------------------ | ---------------- | ----------------------------------------------------------------------- |
| `@barrelsgd/auth`        | Client (browser) | `SessionUserProvider`, `useSessionUser`, `signOut`                      |
| `@barrelsgd/auth/server` | Server only      | Everything else — cookies, sessions, redirects, `authApiFetch`          |

The server entry point imports `server-only`. Importing it in a Client Component is a **build error**, not a runtime error. Never import `@barrelsgd/auth/server` in a file with `"use client"`.

## AuthConfig — define once per app

Every server function takes an `AuthConfig` as its first argument. Define it once in `src/lib/auth-config.ts` and import it everywhere in the same app. Never construct an inline config object at a call site.

```ts
// src/lib/auth-config.ts
export const authConfig: AuthConfig = {
  appName: "my-app",
  authApiBaseUrl: env.AUTH_API_URL,
  authApiPrefix: env.AUTH_API_V1_STR,
  authAppUrl: env.AUTH_APP_URL,
  sessionCookieName: env.MY_APP_SESSION_COOKIE_NAME, // host-only, one per app
};
```

## Standard page auth pattern (Server Component)

```ts
const sessionToken = await readSessionCookie(authConfig);
if (!sessionToken)
  redirect(buildSharedSignInUrl(authConfig, { origin: "..." }));

const { user, access_token } = await exchangeSessionForAccessToken(
  authConfig,
  sessionToken
);
```

Catch `AuthApiError` from `exchangeSessionForAccessToken` — a 401 means the session is expired or revoked. Clear the cookie and redirect to sign-in rather than letting it propagate.

## Single sign-on (ADR-0017)

Apps registered for single sign-on mount `startAppSignIn` at `GET /auth/start` and `completeAppSignIn` at `GET /auth/callback` (see README). Pass the app's client secret from its typed `env`; never expose it to the browser.

## Logout routes

Every app that uses auth must implement:

- `POST /auth/logout` → calls `logoutSession`, then `clearSessionCookie`
- `POST /auth/logout-all` → `signOutOfAllAppsResponse(config, request, { signedOutUrl })`. Its form carries a hidden `account`, the id of the person the page was drawn for: sessions of anyone else signed in since are never ended, and the app itself answers with a short page that says so (409). Without an `account` only this app's session ends.

The client-side `signOut()` POSTs to `/auth/logout`. If the route is missing, sign-out silently fails.

## Which apps use what

| App                                                                                       | Auth model                                                            | Key server functions                                                        |
| ----------------------------------------------------------------------------------------- | --------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| `auth`                                                                                    | Owns sign-in                                                          | `createSession`, `writeSessionCookie`, `buildSharedSignInUrl`               |
| `account`, `admin`, `bookings`, `cap`, `events`, `gaa-admin`, `gmsdash`, `hr`             | Deep integration                                                      | `readSessionCookie`, `exchangeSessionForAccessToken`, `authApiFetch`        |
| `cms`                                                                                     | Single sign-on into Payload                                           | `startAppSignIn`, `completeAppSignIn`, `readSessionCookie`, `logoutSession` |
| `babydoll`, `barrels`, `commit`, `docs`, `elections`, `gms`, `mbia`, `signal`, phone apps | No auth package (the phone apps sign in through the API's app routes) | —                                                                           |

## Anti-patterns

| Anti-pattern                                             | Fix                                                                               |
| -------------------------------------------------------- | --------------------------------------------------------------------------------- |
| Importing `@barrelsgd/auth/server` in a Client Component | Move the call to a Server Component or Route Handler                              |
| Constructing `AuthConfig` inline at a call site          | Define once in `src/lib/auth-config.ts`                                           |
| Using `process.env` for auth config values               | Use the app's typed `env` object from `src/env.ts`                                |
| Swallowing `AuthApiError` without redirecting            | Redirect to sign-in on 401 — do not silently fail                                 |
| Skipping logout route handlers                           | Implement both `/auth/logout` and `/auth/logout-all` in every auth-integrated app |
