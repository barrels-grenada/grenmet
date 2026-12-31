# @barrelsgd/auth

Shared authentication and session package for all Barrels web apps.

Two entry points — client and server — with a strict boundary between them:

| Import                   | Runtime          | Use when                                                  |
| ------------------------ | ---------------- | --------------------------------------------------------- |
| `@barrelsgd/auth`        | Client (browser) | Reading the current user in a component, signing out      |
| `@barrelsgd/auth/server` | Server only      | Middleware, Server Components, Route Handlers, API routes |

The server entry point imports `server-only` and will throw a build error if imported in a Client Component.

---

## Concepts

Auth in this monorepo is session-based, not JWT-based on the client side. The session token is an opaque value stored in an httpOnly cookie. Each server-side request that needs user identity exchanges this token for a short-lived access token by calling FastAPI.

For the full auth flow, see [docs/technical-overview.md — Auth architecture](../../docs/technical-overview.md#auth-architecture).

---

## Client API

Import from `@barrelsgd/auth`:

```ts
import {
  SessionUserProvider,
  useSessionUser,
  signOut,
} from "@barrelsgd/auth";
```

### `SessionUserProvider`

Wrap your app (or a subtree) to make the current user available via `useSessionUser`.

```tsx
// In your root layout or provider tree
import { SessionUserProvider } from "@barrelsgd/auth";

export default function Layout({ children, user }) {
  return <SessionUserProvider user={user}>{children}</SessionUserProvider>;
}
```

The `user` prop is a `SessionUserPublic | null` — fetch it server-side (see `exchangeSessionForAccessToken` below) and pass it down.

### `useSessionUser`

Read the current user in any Client Component.

```tsx
"use client";
import { useSessionUser } from "@barrelsgd/auth";

export function UserMenu() {
  const user = useSessionUser();
  if (!user) return null;

  return <span>{user.full_name ?? user.email}</span>;
}
```

Returns `SessionUserPublic | null`.

### `signOut(signInPath?)`

Revoke the current session and redirect to sign-in.

```tsx
"use client";
import { signOut } from "@barrelsgd/auth";

<button onClick={() => signOut()}>Sign out</button>

// Custom sign-in path (defaults to "/signin")
<button onClick={() => signOut("/auth/signin")}>Sign out</button>
```

Calls `POST /auth/logout` on the current app's API proxy, then redirects. Safe to call even if the request fails — the redirect always happens.

---

## Server API

Import from `@barrelsgd/auth/server`:

```ts
import {
  // Cookie helpers
  readSessionCookie,
  writeSessionCookie,
  clearSessionCookie,
  clearSessionCookieOnResponse,
  writeSessionCookieOnResponse,
  // Session helpers
  createSession,
  exchangeSessionForAccessToken,
  sessionAccountId,
  refreshSession,
  logoutSession,
  logoutAllSessions,
  getEffectiveAccess,
  loginWithPassword,
  requestPasswordRecovery,
  resetPassword,
  // Single sign-on into an app (ADR-0017)
  startAppSignIn,
  completeAppSignIn,
  // Account status routes for public sites
  accountStatusResponse,
  signOutResponse,
  signOutOfAllAppsResponse,
  noticeCookieName,
  // Redirect helpers
  buildSharedSignInUrl,
  getSafeLocalReturnTo,
  getRequestOrigin,
  // Typed fetch
  authApiFetch,
  authApiFetchResponse,
  authApiFormFetch,
} from "@barrelsgd/auth/server";
```

All server functions take an `AuthConfig` object as their first argument. Define this once per app:

```ts
// src/lib/auth-config.ts
import type { AuthConfig } from "@barrelsgd/auth";
import { env } from "@/env";

export const authConfig: AuthConfig = {
  appName: "my-app",
  authApiBaseUrl: env.AUTH_API_URL,
  authApiPrefix: env.AUTH_API_V1_STR,
  authAppUrl: env.AUTH_APP_URL,
  sessionCookieName: env.MY_APP_SESSION_COOKIE_NAME, // host-only, one per app
};
```

---

### Cookie helpers

#### `readSessionCookie(config)`

Read the session token from the incoming request cookie store.

```ts
const sessionToken = await readSessionCookie(authConfig);
// string | null
```

#### `writeSessionCookie(config, sessionToken, sessionExpiresAt)`

Write the session cookie on the response (e.g. after sign-in).

```ts
await writeSessionCookie(
  authConfig,
  session.session_token,
  session.session_expires_at
);
```

#### `clearSessionCookie(config)`

Clear the session cookie (e.g. on sign-out).

```ts
await clearSessionCookie(authConfig);
```

#### `clearSessionCookieOnResponse(config, response)`

Clear the session cookie on a `NextResponse` object. Use in middleware or Route Handlers where you have a response object.

```ts
import { type NextResponse } from "next/server";

clearSessionCookieOnResponse(authConfig, response);
```

---

### Session helpers

#### `exchangeSessionForAccessToken(config, sessionToken)`

Exchange a session token for a short-lived access token and the current user. This is the primary way to authenticate a server request.

```ts
import {
  readSessionCookie,
  exchangeSessionForAccessToken,
} from "@barrelsgd/auth/server";
import { redirect } from "next/navigation";

export default async function ProtectedPage() {
  const sessionToken = await readSessionCookie(authConfig);
  if (!sessionToken)
    redirect(buildSharedSignInUrl(authConfig, { origin: "..." }));

  const { user, access_token } = await exchangeSessionForAccessToken(
    authConfig,
    sessionToken
  );
  // user: SessionUserPublic
  // access_token: string — use this in Authorization headers for FastAPI calls
}
```

Throws `AuthApiError` if the session is invalid or expired. Handle this by clearing the cookie and redirecting to sign-in.

#### `createSession(config, { email, password, appName?, clientType? })`

Create a new session. Used by `web-auth` on sign-in. Returns `SessionLoginResponse` (includes `session_token`, `user`, `access_token`).

```ts
const session = await createSession(authConfig, {
  email: "user@example.com",
  password: "...",
  appName: "web-auth",
});
await writeSessionCookie(
  authConfig,
  session.session_token,
  session.session_expires_at
);
```

#### `refreshSession(config, sessionToken)`

Refresh an expiring session. Returns a new `SessionLoginResponse` with an updated token and expiry.

#### `logoutSession(config, sessionToken)`

End the account session and the apps opened in this browser. For automatic expiry use `releaseSession` to let go of only this app.

#### `browserSignOutResponse(config, options)`

After the origin and page account checks, use this for a browser sign-out form.
It calls `signOutOfBrowser`, clears this app's cookie and redirects to
`options.signedOutUrl`. When the API does not confirm sign-out, it calls
`options.reportError` and adds `app=<registry key>&done=not-ended` to auth's
signed-out address so the person can try again. With `json: true` the caller
gets HTTP 502 on failure and 200 on success.

#### `logoutAllSessions(config, sessionToken)`

Revoke all sessions for the user.

---

### Redirect helpers

#### Lock and unlock (staff apps, ADR-0086)

After an hour without activity the session of a staff app is locked: `isSessionLocked(error)`
is true for the API's refusal. **Keep the cookie then**, the unlock needs it.

- `sessionLockResponse(config, request)`: the app's `POST /auth/lock`. The page asks for the
  state, reports typing and sends the password or passkey; the session secret comes from the
  cookie. Same-origin requests only.
- `signInOrUnlock(config, request, unlockPath)`: the app's `/auth/start`.
- `loadUnlockPage(config, returnTo)`: what the unlock page needs, or where to go instead.
- `refuseSignOutOfOther(config, request)`: first in the app's `POST /auth/logout`. The
  answer when the form names another account than the one signed in now, else null.

An app with organisation addresses at the top (`/<slug>`) puts the page at `/auth/unlock`.

The screens are in `@barrelsgd/admin-kit` (`SignInWatch`, `UnlockPage`).

#### `buildSharedSignInUrl(config, { origin, returnTo? })`

Build a redirect URL to `web-auth` that includes the return destination. Use this to send unauthenticated users to sign-in.

```ts
import { headers } from "next/headers";
import { buildSharedSignInUrl, getRequestOrigin } from "@barrelsgd/auth/server";
import { redirect } from "next/navigation";

const requestHeaders = await headers();
const origin = getRequestOrigin(requestHeaders);
redirect(buildSharedSignInUrl(authConfig, { origin, returnTo: "/dashboard" }));
```

#### `getRequestOrigin(requestHeaders)`

Derive the request origin from headers. A deployed app uses only `Host` (the name the proxy or Cloudflare routed); development also honours `x-forwarded-host`. Use this to build absolute return URLs.

#### `getSafeLocalReturnTo(value)`

Validate a `returnTo` value from a query parameter. Returns `null` if the value is not a safe local path (must start with `/`, must not be `//`).

### Single sign-on helpers (ADR-0017)

For apps registered for single sign-on in `apps/api/fastapi/src/auth/apps.py`
(with a client secret). Mount both as route handlers:

```ts
// src/app/auth/start/route.ts — link "Continue with your Barrels account" here
export function GET(request: NextRequest) {
  return startAppSignIn(authConfig, request); // ?returnTo=/local/path
  // A staff app: signInOrUnlock(authConfig, request, "/auth/unlock"), so that a locked
  // session goes to the app's unlock page instead.
}

// src/app/auth/callback/route.ts — the app's registered callback
export function GET(request: NextRequest) {
  return completeAppSignIn(authConfig, request, {
    clientSecret: env.MY_APP_SSO_CLIENT_SECRET,
    failurePath: "/sign-in", // lands on /sign-in?sign_in=expired
  });
}
```

`keepAppSession` can come before it: a link that names its person (`?account=`) goes
straight on when the app is already open for them, and gets null, so a sign-in, in
every other case.

`startAppSignIn` stores a random state and the local return path in a
short-lived `<sessionCookieName>_sso` cookie and redirects to
`<authAppUrl>/continue`. `completeAppSignIn` checks the state, redeems the
one-use code server-side with the client secret, sets the app's own session
cookie and redirects back. `writeSessionCookieOnResponse` is the
`NextResponse` variant of `writeSessionCookie`.

The GMS climate request uses `accountStatusResponse` for `GET /auth/me` and
`signOutResponse` for `POST /auth/logout`. This fetch-only flow keeps the
cookie for a retry on 502. The form and the shared `AccountButton` send the
page account and explain a 409 (another account) or a failed sign-out in place.

---

### `authApiFetch<T>(config, path, init?)`

Type-safe fetch wrapper for FastAPI auth endpoints. Forwards user-agent and IP headers, serialises the request body as JSON, and throws `AuthApiError` on non-2xx responses.

```ts
const data = await authApiFetch<MyType>(authConfig, "/some/endpoint", {
  method: "POST",
  body: { key: "value" },
});
```

The URL is built as `authApiBaseUrl + authApiPrefix + path`. Do not include the prefix in `path`.

`accessToken` is sent as `Authorization: Bearer`; `idempotencyKey` as the `Idempotency-Key` header (ADR-0026), for routes that require one.

---

### `requestApiClient(config, request?)`

A generated `@barrelsgd/api-client` client for one incoming request, with the headers, timeout and `AuthApiError` of `authApiFetch`. Prefer it to a typed path: a renamed route then fails the type check.

```ts
const client = await requestApiClient(authConfig, {
  accessToken,
  organisationId, // X-Barrels-Organisation
});
const picture = await opspictureGetPicture({
  client,
  validator: { response: opsPictureSchema }, // or parse the result
}).unwrap();
```

`request` also takes `idempotencyKey`, `background` and `timeoutMs`. Make a new client for every request and never keep it: it carries that person's token. Never put a token into `configureApiClient`.

### `switchedOn(config, keys, report)`

Which release switches are on, for a menu item or a panel of an unfinished feature in a staff app ([landing switched off](../../docs/agents/landing-switched-off.md)). Never rejects: an error goes to `report` and reads as off.

## Types

```ts
import type {
  AuthConfig,
  SessionUserPublic,
  SessionPublic,
  SessionAccessTokenResponse,
  SessionLoginResponse,
  AuthApiError,
} from "@barrelsgd/auth";
```

### `SessionUserPublic`

```ts
interface SessionUserPublic {
  id: string;
  email: string;
  full_name: string;
  is_active: boolean;
  is_superuser: boolean;
}
```

### `AuthApiError`

Thrown by `authApiFetch` and all session helpers on non-2xx responses.

```ts
import { isAuthApiError } from "@barrelsgd/auth";

try {
  await exchangeSessionForAccessToken(authConfig, token);
} catch (error) {
  if (isAuthApiError(error)) {
    console.error(error.status, error.detail);
    // 401 → redirect to sign-in
  }
  throw error;
}
```

Fields:

- `status`: the HTTP status.
- `detail`: the API's one-line reason. For a 422 this is often just `"Validation error"`.
- `errors`: the field-level problems of a 422, as the API lists them: `{ type, loc, msg }[]` (`ValidationErrorItem` from `@barrelsgd/api-client`). `loc` is the path to the field, for example `["body", "info", 0, "web"]`. It is `[]` when the API sent no list, and items that do not match the shape are dropped. Show `msg` next to the field it names; never assume the list is non-empty.

---

## Which apps use it

`account`, `admin`, `auth`, `bookings`, `cap`, `cms`, `events`, `gaa-admin`,
`gmsdash` and `hr` import `@barrelsgd/auth` and `@barrelsgd/auth/server`
(each defines its `AuthConfig` in `src/lib/auth-config.ts`; `cap` in
`src/lib/desk/auth-config.ts`). Find the exact calls with
`grep -rn "@barrelsgd/auth" apps/web/<app>/src`. The public sites and the phone
apps do not use it.

## Mutation testing

`pnpm --filter @barrelsgd/auth test:mutation` runs StrykerJS from `packages/mutation-testing` (separate so Stryker's Babel 8 does not fork how next resolves its peers) (weekly in CI, `.github/workflows/mutation-testing.yml`). It runs in place: run on a clean tree; a killed run can leave mutated src files, restore them with `git checkout -- packages/auth/src`.
