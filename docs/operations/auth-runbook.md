# Auth (Barrels ID) runbook

**Status:** Active guide  
**Owner:** Barrels Grenada engineering  
**Last updated:** 2026-12-26

What it is, where it runs, how to check it and roll it back for `apps/web/auth`, the
sign-in hub every other Barrels app redirects to (ADR-0017). Code context:
`apps/web/auth/AGENTS.md`. Ports and hosts: [ports](../ports.md).

## What it is

`@barrelsgd/web-auth` signs people in and creates Barrels accounts. Its first screen
offers an emailed six-digit code and Google. An existing password is available under
**More ways to sign in → Sign in with a password**. An eligible account with a registered
passkey can also sign in with it, from the email box or under **More ways to sign in**, when the browser supports passkeys and the feature is enabled.
Auth calls FastAPI under `/api/v1/auth/`. Other apps get their own session through `/continue`.
FastAPI also calls `POST /api/email/render` to render email templates.

## GMS Admin staff sign-in

1. Open GMS Admin and use your own approved staff account. If Auth asks who is signing
   in, check the name and choose **Use another account** as needed. If GMS Admin opens
   directly, check the name in the account menu before entering an observation.
2. One sign-in opens GMS Admin and every other staff app of this browser for up to 12
   hours, while you worked in one of them in the last hour. After an hour without
   activity the page is locked: unlock it with your passkey or password, and what you
   typed is still there. If Auth asks you to sign in again, follow that prompt. It starts
   with your email, as always; if you use a password, choose **More ways to sign in** and
   **Sign in with a password**.
3. If prompted to **Set up two-step verification**, choose **Open account security**,
   set up your authenticator, save your recovery codes and sign in again. If asked to
   **Confirm your two-step sign-in**, use **Sign in again** with an authenticator or
   recovery code. When passkey confirmation is enabled, eligible privileged staff can
   choose **Use your passkey or a recovery code**. Superusers use their authenticator
   or a recovery code.

If you still cannot sign in or open the register, contact the GMS lead and follow the
[existing reporting procedure](eregister-78958-parallel-run-runbook.md) while access is restored.

## Where it runs

DigitalOcean stack behind Traefik and Cloudflare: production `auth.barrels.gd`, staging
`auth.staging.barrels.gd`, local port 3000. Service `web-auth` in the Compose files.

## Health check

| Check | Answer |
| --- | --- |
| `GET https://auth.barrels.gd/api/health` | `{"status":"ok","service":"web-auth"}` (the deploy requires it) |
| `GET https://api.barrels.gd/api/v1/utils/ready/` | `{"status":"ready"}`; auth cannot sign anyone in while this fails |
| Open `https://auth.barrels.gd/` | A signed-out browser opens the sign-in page. An existing session may open Account or return to the requested app. |

Use the staging host first when you are unsure. Health table: [ports](../ports.md#served-by-the-digitalocean-stack-traefik),
liveness and readiness rules: [infrastructure](../infrastructure.md#health-checks).

## Common failures

| Symptom | Cause | Fix |
| --- | --- | --- |
| An app bounces between itself and auth, or its `/auth/callback` answers 503 | The app's `*_SSO_CLIENT_SECRET` is missing or differs between the API and the web app | The owner sets the same value (at least 32 characters) for both; [troubleshooting](../troubleshooting.md#infinite-redirect-loop-on-sign-in) |
| Sign-in loops after the code step | `AUTH_APP_URL` wrong, or `AUTH_ALLOWED_RETURN_HOSTS` on auth lacks the app's host | The owner corrects the variable and redeploys with the owner's go ([env](../env.md)) |
| Return link goes to the account home instead of the app | `returnTo` failed the safe-return check (`src/lib/return-to.ts`) | The target host must be allowed; check the host list |
| Emails look unstyled or are not sent | The email render endpoint fails or `EMAIL_RENDER_SECRET` differs from the API's | Check auth logs and the shared secret |
| 401 `session_locked` from the session exchange | A staff app was not used for an hour; the session is kept | Unlock the page with the passkey or password. Do not clear the cookie: that ends the sign-in and loses typed work |
| Any other 401 from the session exchange | The sign-in ended: its 12 hours are over, or it was signed out | Sign in again. Keep an open page open and use its "Sign in again" link, which opens a new tab |
| Old password, security or sessions links return 308 | By design: those pages moved to the account app (ADR-0057) | Use `account.barrels.gd` |

## Roll back

Application rollback is a redeploy of the previous release's images, by digest, through
the **Deploy** workflow; follow [release runbook, rollback and redeploy](release-runbook.md#rollback--redeploy).
It never undoes database migrations (see the same section). Tell the owner before and after:
production deploys need the owner's go. For an incident, start with the
[incident runbook](incident-runbook.md).

Do not roll back the API image to a release from before encrypted TOTP support without
reading the warning in the incident runbook (Rollback).

In every browser app, **Sign out** ends the account session and the apps opened
in that browser. A phone app ends only its own session and offers **Sign out of
Barrels on this phone**. To end all sessions on all devices, use **Sign out
everywhere** under Your devices in the account, on auth's `/sign-out` page or
in the GMS Admin menu.
