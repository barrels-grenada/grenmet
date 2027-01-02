# Security Baseline

**Status:** Active reference  
**Owner:** Barrels Grenada engineering  
**Last updated:** 2026-12-23

This guide records the current Barrels Grenada security posture and the rules that keep docs and code aligned. It is not a full organizational security policy; it is the repo-level baseline for engineers. Anonymous write paths and the account-required rule: `docs/security/account-required-audit.md`.

## What we protect, and from whom

This section states priorities, so that a design or a review knows what to weigh. It says nothing about how well anything is protected today.

What matters most, in this order:

1. **Warnings.** A false, altered, late or missing warning can cost lives.
2. **Staff and personal data.** HR, attendance, contact and account records.
3. **Sign-in and sessions.** Nobody acts as somebody else.
4. **Separation of organisations.** One organisation never sees or changes another's data.
5. **The publishing chain.** What reaches the public and partners, and the path from a code change to a release.
6. **Backups.** Data can be restored, and a copy is as private as the original.

Who we expect to face:

- the curious public, trying addresses and forms;
- a real account with more access than its job needs;
- a former employee;
- whoever holds a lost or stolen phone;
- an automated scanner;
- a poisoned dependency;
- an instruction hidden in outside text (an issue, a comment, an email, a web page or a data feed) that a person or an agent is asked to obey.

**Serious** means someone could issue, change or suppress a warning or official product; read personal data that is not theirs to read; act as another person or organisation; change what is released without its checks; or destroy data beyond recovery. A serious finding comes before other work, and its detail is kept out of this public repository.

**What we knowingly accept:** public weather data and pages will be copied and republished, and the source code is public, so no protection may depend on the code being secret.

## Implemented Controls

| Area | Current implementation |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Secret storage | Local secrets live in `.env.local` files. Staging and production secrets are read from GitHub Environments and rendered into a temporary `runtime/.env.local` on the runner by `scripts/production/render-env.py` during deployment. |
| Secret validation | FastAPI rejects weak/default deployment secrets for non-local environments in `apps/api/fastapi/src/config.py`. |
| HTTPS | Traefik terminates TLS with Let's Encrypt on ports 80/443 and redirects HTTP to HTTPS. |
| Dashboard protection | The Traefik dashboard has no public route: it is served on an internal entrypoint published on `127.0.0.1:8080` only (SSH tunnel) and still asks for `USERNAME`/`HASHED_PASSWORD`. Staging Adminer uses its own `ADMINER_BASIC_AUTH_USERS`. |
| CORS | FastAPI only enables CORS when `BACKEND_CORS_ORIGINS` or `FRONTEND_HOST` is configured. Allowed methods and headers are explicit (`cors_options` in `src/main.py`): `Authorization`, `Content-Type`, `X-Barrels-Organisation` and `Idempotency-Key`. Origins are exact, per environment, never a pattern (`tests/test_browser_app_cors.py`). |
| Browser session | Web sessions use an opaque token in an `httpOnly`, `SameSite=Lax` cookie. `secure` is enabled when `NODE_ENV=production`. |
| API auth | FastAPI validates bearer JWTs for API requests. Browser apps exchange the opaque session token for short-lived access tokens server-side. |
| Session reuse | Refreshing rotates the session secret. A rotated secret replayed after `SESSION_REUSE_GRACE_SECONDS` (30 s) ends the session chain it started, revokes its live end and writes a `session_reuse_detected` audit row (#2193). Sign-out does not trigger this. |
| Authorization | FastAPI has superuser checks plus role, permission, and scoped role-assignment checks. CAP uses explicit permission keys such as `cap.alert.publish`. |
| Rate limiting | Every API route has a default per-client limit (`DEFAULT_RATE_LIMIT_PER_MINUTE`, 1000; `DEFAULT_RATE_LIMIT_MODE` defaults to `log`, which records but does not refuse; public warning and forecast reads, health checks and provider callbacks are not counted; `src/rate_limit.py`). Login and password recovery/reset endpoints use SlowAPI limits: `10/minute` for login flows and `5/minute` for recovery/reset. Password recovery is also capped at 5 mails per mailbox and 20 requests per client address an hour. |
| Sign-in lockout | See "Sign-in lockout and recovery caps" below. |
| Webhooks | The Resend webhook verifies Svix signatures with `RESEND_WEBHOOK_SECRET` and rejects a missing or invalid signature. With the secret unset it fails closed (401) outside local development; only a local stack logs a warning and accepts events (`apps/api/fastapi/src/webhooks/router.py`). |
| CAP feed and import fetches | Registered CAP feeds must be `https` on port 443, with no credentials and no literal private host (checked when the URL is saved). Every fetch re-checks the host resolves to a public address, connects to that checked address, follows no redirects, has a fixed timeout and reads at most 5 MB (`apps/api/fastapi/src/cap/safe_fetch.py`). A feed registered on plain `http` before the rule keeps working for 14 days from the day it was first flagged, then is skipped with the error "plain http no longer allowed" until its URL is changed to `https`. See `docs/api/cap-reference.md` (Imports; Public views, fetches and feed URLs). |
| Outbound request forgery (OWASP A10) | Every outbound request to a URL a user or customer chose (outbound webhooks, CAP webhooks, CAP import and feeds, external booking calendars) resolves the host and refuses it unless every address is public by one shared rule, `apps/api/fastapi/src/utils/safe_url.py`: loopback, private, link-local (169.254.169.254 metadata), CGNAT (100.100.100.200), unspecified, broadcast, multicast, reserved, IPv6 unique local and site-local, 6to4, IPv4-compatible, and IPv4-mapped or NAT64 forms of any of these; `localhost`, `.local`, `.internal` and `.localdomain` names are refused before any lookup. The request then connects to the address it checked and never follows a redirect. Browser push goes only to listed push services. `tests/test_outbound_http_inventory.py` fails on any new outbound HTTP module until it is reviewed and listed; `tests/test_outbound_ssrf.py` tests each fetcher (#2353). |
| Vulnerability scanning | Image verification blocks fixable high/critical findings before publishing; JSON/SARIF evidence is retained. The initial enforcement candidate still requires remediation and staging acceptance. |
| Base image supply | Third-party base and service images are pinned by digest and copied by digest from Docker Hub to `ghcr.io/marcus100/base/` by the `Mirror base images` workflow; builds and CI service containers pull the mirror. The workflow's write token never runs repository code. See `docs/operations/ci-base-images.md`. |
| Error tracking | FastAPI initializes Sentry outside local environments when `SENTRY_DSN` is set. Next.js apps include Sentry instrumentation files and build-time Sentry configuration. |
| Analytics | Production-only. GA4 and PostHog follow the privacy choice; PostHog also counts cookieless (ADR-0075). See ADR-0045 and `docs/operations/analytics-monitoring.md`. |

## Rules For Engineers

- Never commit populated `.env`, `.env.local`, or `.env.*.local` files.
- Do not place secrets in docs, screenshots, fixtures, seed data, or console output.
- Access env vars through the app's typed env module, except shared packages that cannot depend on app-local env files.
- Use `@barrelsgd/auth/server` helpers for browser session cookies.
- Use generated `@barrelsgd/api-client` code for FastAPI calls from web apps.
- Protect new FastAPI endpoints with `CurrentUser`, `CurrentSuperUser`, or explicit permission checks unless the endpoint is intentionally public.
- Keep public endpoints documented in `docs/api/contracts.md`.
- "Download your data" (`POST /auth/users/me/export`, #2921; for a closed account `POST /auth/closed-account/export` with the restore proof, which signs nobody in, #5140) is built when asked and returned as an attachment (`Cache-Control: no-store`, `nosniff`); no copy is stored and no link or mail carries it. Signed in, it needs the recent sign-in of account deletion. Per account, both together: 20 starts an hour, five downloads in 24 hours (counted from audit lines). Each download writes one audit line (`personal_export`: who, when, format; never content) and a mail to the person. Domains name explicit fields only: never a secret, a token or its hash, or the other person in a connection, conversation, gift or block. The HTML form escapes every value and has no script or outside address.
- No export of audit rows exists today, and history renders as escaped React text. A future audit export (CSV, PDF or any file) must keep the masking of the history views and neutralise formulas as below, so it opens no way round (#3318, ADR-0080).
- Add rate limiting to new password, login, token, webhook, or public write endpoints.
- If a webhook has a signing secret available, rejecting unsigned payloads must be the default.
- Fetch a URL a user, customer or organisation can influence only through `webhooks_out.ssrf.check_url` (or `cap.validation.ensure_public_host`) plus a pinned, no-redirect request (`webhooks_out.pinned_post`, `webhooks_out.pinned_fetch`; CAP calls the latter through `cap.safe_fetch`); list the module in `tests/test_outbound_http_inventory.py`.
- Neutralise spreadsheet formulas in any CSV or XLSX export of text a user can influence: a cell that starts with `=`, `+`, `-`, `@`, a tab (`\t`) or a carriage return (`\r`) gets a leading apostrophe. The tab and carriage return count because some spreadsheets skip them and read the formula behind (see `payments/service.py`, `events/service/settlement.py`, `hr/payroll/export.py`).

## Authorization Model

FastAPI authorization currently has three layers:

1. Superuser-only dependencies for administrative operations.
2. Role and permission checks through `src.auth.policy`.
3. Scoped role assignments with `SELF`, `DEPARTMENT`, and `ALL` scopes.

App-scoped access (ADR-0016) adds a fourth layer: self-service apps grant
`app.<key>.access` through a default role, their tokens carry an `app` claim that
staff routes refuse, and self-service accounts keep `registration_pending=True` so
the staff gate never admits them. Phone code delivery stays disabled until a
provider is approved.

CAP operations rely on permission keys:

| Permission | Typical use |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `cap.alert.read` | Read CAP alert records and audit events |
| `cap.alert.create` | Create or duplicate alerts, issue an Update, draft from a hazard profile |
| `cap.alert.import` | Import an alert from XML or a URL (split from create, #3424) |
| `cap.alert.escalate` | Raise a saved GMS alert to a warning draft (split from create, #3424) |
| `cap.alert.edit` | Edit draft, submitted, or approved alerts |
| `cap.alert.submit` | Move draft alerts to submitted for approval (ADR-0023) |
| `cap.alert.approve` | Approve submitted alerts; the author may approve their own (ADR-0023 as amended). Privileged MFA applies |
| `cap.alert.review` | Record a colleague review of an alert (split from approve, #3424). Privileged MFA applies |
| `cap.alert.publish` | Publish approved alerts (a Cancel message also needs `cap.alert.cancel`). Privileged MFA applies |
| `cap.alert.cancel` | Cancel a published alert. Privileged MFA applies, like publish |
| `cap.alert.expire` | Expire a published alert by hand. Privileged MFA applies, like publish |
| `cap.alert.publish_emergency` | Duty supervisor only: publish without approval with a mandatory reason, always audited as `emergency_publish`. Privileged MFA applies |
| `cap.settings.read` | Read CAP sender settings (split from settings.manage, #3424) |
| `cap.settings.manage` | Change CAP settings |
| `cap.areas.manage` | Create, edit and delete predefined areas (split from settings, #3424) |
| `cap.integrations.manage` | No route checks it since #3424; its holders still receive send-failure notifications (`notifications/gms.py`) |
| `cap.integrations.read` | Read integration and job-event state |
| `cap.webhooks.manage` | Register, change and disable CAP webhooks |
| `cap.feed.read` | List external feed sources (split from feed.manage, #3424) |
| `cap.feed.manage` | Add and change external feed sources |
| `cap.feed.delete` | Delete an external feed source (split from feed.manage, #3424) |

## Deployment And Infrastructure

Security-sensitive deployment facts:

- Production deployment runs on a self-hosted runner labeled `production`.
- Staging deployment runs on a self-hosted runner labeled `staging`.
- The deploy workflows render a temporary `runtime/.env.local`, sanitize it in logs, and remove it in cleanup.
- Compose files use private Docker networks per environment.
- PostgreSQL is published on the droplet's private IP only (`${CORE_PRIVATE_IP}:5432` in `docker-compose.deploy.yml`, validated as an RFC1918 address by `render-env.py`), never on the public interface. Anything else on the same DigitalOcean VPC can reach it, so a DigitalOcean Cloud Firewall must restrict inbound 5432 to the hosts that need it. Local compose exposes port `5432` for development.
- Adminer is included in staging and local development. Production compose currently does not include Adminer.
- Forwarded headers (`X-Forwarded-For`) are trusted by Traefik from nobody, unless `CLOUDFLARE_PROXY_ENABLED` is on; then only from Cloudflare's vendored ranges (`infra/cloudflare/ip-ranges.txt`), with the visitor counted two hops from the right everywhere it is used, the origin firewall limited to the same ranges, and an origin gate that answers 403 to a Cloudflare-address connection without the zone's secret `X-Barrels-Origin` header (added by a Cloudflare Transform Rule, removed before any app sees it), so another Cloudflare customer cannot reach the droplet and choose its own address ([Cloudflare proxy runbook](operations/cloudflare-proxy.md)).
- Traefik reads Docker only through `traefik-socket-proxy` (read-only container/event endpoints on an internal network); no internet-facing container mounts the Docker socket. Traefik runs read-only with all capabilities dropped except `NET_BIND_SERVICE`.
- Every staging host sits behind one Cloudflare Access gate over `*.staging.barrels.gd` (staff emails plus the CI service token, one-month session; the API host is open by an Access bypass because browser apps call it cross-origin) and sends `X-Robots-Tag: noindex, nofollow`; there is no shared staging password. Adminer keeps its own `ADMINER_BASIC_AUTH_USERS` login. Production is unaffected.
- Every HTTPS request is capped at 100 concurrent requests per client IP; request bodies are limited to 30 MiB at the edge on the API, CMS and staging Adminer (Traefik `buffering`, which also buffers responses). The Next.js web apps have no edge body limit on purpose, because response buffering would break streaming and loading states: Next.js 16 caps server-action bodies at 1 MB by default (no app raises `serverActions.bodySizeLimit`) and the only web route that takes a file as its body is the photo route of Ops (`/api/photos/<org>`: this site only, a signed-in person, images up to 2 MB, passed on to storage by the rules of FastAPI). Access logs are JSON without request headers or query strings.

## Security Gaps To Track

The following are not globally implemented yet:

- Content Security Policy for all Next.js apps. Traefik already sends HSTS (one year with `includeSubDomains`, #2348, #2900; `api.barrels.gd` answered with it on 11 Dec 2026), nosniff, X-Frame-Options and Referrer-Policy on every host. `admin.barrels.gd` shows no HSTS from outside because Cloudflare Access answers the unauthenticated request with its own 302 before Traefik; see the owner step in #2348. `cap` and `events` enforce from 13 Dec 2026 (#2348: no production CSP report for 14 days except one blocked Facebook script on events; rollback is removing them from `ENFORCED_APPS`). CSP is Report-Only on `docs`, `signal`, `mbia`, `elections`, `cms`, `gaa-admin` and `gmsdash` (`packages/ui/src/lib/content-security-policy.ts`; where a report goes is under Report scrubbing below), and on `babydoll` through response headers (`apps/web/babydoll/public/_headers` for Cloudflare Pages, mirrored in `apps/web/babydoll/vercel.json` until the Vercel project is gone; a test keeps the two in step). Babydoll became a static export on 13 Nov 2026, so it has no server code. Enforcement follows a clean 7-day report window per app; an app with no production traffic yet and no third-party origin may be enforced after a browser walk of a production build (`hr`, `ops`). `admin` (admin.barrels.gd) enforces from 30 Nov 2026 (`ENFORCED_APPS`, #1657 item 6): it sends the same policy as an enforcing `Content-Security-Policy` without reporting directives, and keeps the Report-Only header, which reports each violation once. `admin` moved to a per-request nonce policy (`NONCE_APPS`, proxy-set, `script-src 'self' 'nonce-<n>' 'strict-dynamic'`, no `'unsafe-inline'`; `style-src` keeps it; #2348 slice 2), the first app off `'unsafe-inline'` for scripts. `account` and `auth` enforce the same way from 4 Dec 2026 (#2348 step 1, `ENFORCED_APPS`), and moved to the same per-request nonce policy in #2348 slice 3 (their proxies set it; the root layouts pass the nonce to next-themes' inline theme script; every page of both apps now renders per request). The nonce apps' proxies add `no-transform` to `Cache-Control` (`noTransformCacheControl`): Cloudflare then skips its HTML rewrites, whose injected scripts (Email Obfuscation's `email-decode.min.js`) carry no nonce and would be blocked, showing "[email protected]" instead of the address. Their gate is a clean Sentry CSP report window in production: the coordinator checked Sentry production CSP reports on 4 Dec 2026 (`interface_type:csp`, 14 days) and found none for `account` or `auth`. `bookings` moved to the same per-request nonce policy in #2348 slice 4 (`NONCE_APPS`; its proxy sets the policy and `no-transform`, the root layout reads the request headers so every page renders per request, and the studio's `ThemeBootScript` takes the nonce) and enforces from 12 Dec 2026 (`ENFORCED_APPS`): the only report in the last 14 days was the `/signin` `connect` report (GRENMET-PRODUCTION-V, last seen 2 Dec 2026, fixed by #2611), and none arrived after it. Rollback: remove `bookings` from `ENFORCED_APPS`. Rollback: remove the app from `ENFORCED_APPS` and redeploy. Its gates were met on 30 Nov 2026: Cloudflare Access is on for admin.barrels.gd, and Sentry showed zero admin CSP reports in production for the previous 14 days. `gmsdash` moved to the same per-request nonce policy in #2348 slice 5 (`NONCE_APPS`; its proxy sets the policy and `no-transform`, and the root layout awaits `connection()` so every page renders per request). It stays Report-Only: it is not in `ENFORCED_APPS` until a clean 7-day report window in Sentry is confirmed; adding it is then a one-line change, and rollback of the nonce policy is a revert of that PR. `gaa-admin` and `hr` moved to the same per-request nonce policy in #2348 slice 6 (`NONCE_APPS`; `gaa-admin` keeps `frame-src 'self' blob:` for its PDF previews). Each has its own `/csp-report` route and proxy exemption, and its proxy leaves Cache-Control alone on route handlers. `hr` is in `ENFORCED_APPS` (see below); `gaa-admin` stays Report-Only and is not. Babydoll has no Sentry and its policy has no report address, so its violations appear only in the browser console, and its 7-day window cannot be measured until a report endpoint exists (follow-up). The Report-Only apps outside `NONCE_APPS` use a non-nonce policy with no `'unsafe-eval'`. Enforcing any of them still needs evidence that nothing breaks (a clean report window, or the walk above); `account` and `auth` were enforced on 4 Dec 2026 after theirs, and the rest stay Report-Only. `events` shows images and avatars through `/files/<id>`, a same-origin link that redirects to the storage host; `events`, `account` and `bookings` all list that host: `UPLOADED_IMAGES` in `APP_SOURCES` holds the API origins and the Spaces origin (`https://nyc3.digitaloceanspaces.com`, which presigned links use path-style, the same origin as `STORAGE_ENDPOINT_URL`), so profile photos do not fall back to initials when the policy is enforced. `STORAGE_PUBLIC_BASE_URL` is not used for presigned links. The constant assumes both environments' `STORAGE_ENDPOINT_URL` is that host; confirm it before enforcing (#1335). #2163 (30 Nov 2026) traced the Sentry Report-Only violations of 16–30 Nov to code. The `eval` reports came from Zod 4's browser probe (`new Function("")` on the first object parse). Each app with client-side Zod now calls `config({ jitless: true })` first in `instrumentation-client.ts` (`src/lib/zod-jitless.ts`); no `'unsafe-eval'` was added. The Cloudflare beacon, the uploaded-image origins (`api.barrels.gd`, the Spaces host), GA4's `www.google.com` and the Gravatar fix were already in the policy or the code (18–24 Nov), so the remaining reports should be from before those releases. Gravatar and `data:` fonts are not allowed. Before enforcing another app, confirm that no reports arrive after its release. #2726 (5 Dec 2026) checked the 30-day Sentry reports against the policy on `dev`. One gap was open: the weather site (`gms`) allowed Turnstile in `script-src` and `connect-src` but not in `frame-src`, so the data-request and newsletter widgets would not open under enforcement; `https://challenges.cloudflare.com` is now in all three directives on every app that renders the widget (`auth`, `babydoll`, `bookings`, `docs`, `events`, `gms`, `mbia`, `signal`) and on no other app. The rest were already closed: the Studio settings `eval` was Zod's probe (jitless since v1.16.0, 1 Dec 2026; a production build of the bookings app has only two `Function(...)` calls in its browser bundles: that probe, which jitless mode skips, and a last-resort global lookup in Next's legacy-browser polyfill file, which modern browsers do not load); the Cloudflare Web Analytics beacon (`https://static.cloudflareinsights.com`, reporting to `https://cloudflareinsights.com`) is in the shared baseline of every app; uploaded images are allowed on `bookings`, `events` and `account` from the two API origins and the Spaces origin, and on `gaa-admin` and `ops` (photos of cleaning problems) from the Spaces origin; presigned uploads to the Spaces origin are allowed in `connect-src` only on `bookings`, `events` and `account`, the apps that upload from the browser; and the bookings `/signin` report came from a client fetch that followed the redirect to the auth app, which #2611 turned into a full page load. A report names the address before a redirect, so an image blocked at the storage host was reported under `api.barrels.gd` or `bookings.barrels.gd`. Both API origins are listed in every environment because one image is built and promoted by digest to staging and production, and the header is fixed at build time; a per-environment list needs the header to be set at request time (follow-up under #2348). `packages/ui/src/lib/content-security-policy.test.ts` holds the full host list per app and fails on a missing host, an extra host, a wildcard, a bare scheme, `'unsafe-eval'` or `'unsafe-inline'` outside `script-src` and `style-src`. `barrels` enforces its own policy: `build.mjs` turns the headers in its `vercel.json` into the Cloudflare Pages `_headers` file. Report scrubbing (#3462, ADR-0037): a violation report names the page's address, and a manage link or a link with a query string carries a bearer secret, so every app with a server (`SAME_ORIGIN_REPORT_APPS`: `admin`, `account`, `auth`, `bookings`, `cap`, `cms`, `events`, `gaa-admin`, `gms`, `gmsdash`, `hr`, `ops`) reports to its own `/csp-report` route handler (`packages/ui/src/lib/csp-report.ts`), which keeps an allow-list of fields, cuts every address to origin plus a path template (no token, query or fragment) and forwards to Sentry. It reads the body as a stream with a 16 KB cap, clamps free text to 300 characters without control characters, and forwards at most 60 reports a minute per server instance (a per-isolate sample: the repository has no rate-limit helper for route handlers, and the Sentry key is public anyway). Only valid reports count against the cap, so junk POSTs cannot use it up; but anyone can still send valid-looking reports, so a quiet Sentry window during a flood is not proof of a clean policy (#3489). The static exports (`docs`, `signal`, `mbia`, `elections`, `babydoll`, `barrels`, `commit`, `games`) have no route handler, so their policies name no report address: a browser must not report straight to Sentry. Their violations show only in the browser console until there is a report intake of our own; that intake comes before they move to hashes and enforcement (#2348).
  - `gms` (the public weather site, weather.barrels.gd) enforces from 21 Dec 2026 (#2348): no production report in 14 days, with public traffic; static policy, `'unsafe-inline'` kept. Its reports go to its own `/csp-report` route (`SAME_ORIGIN_REPORT_APPS`, `createCspReportHandler`), which cuts addresses to origin and path template before Sentry, so `?token=` links never reach it (ADR-0037); it stays out of `NONCE_APPS` for now, although its pages are drawn for each visit and could carry one. The `/alerts` pages are drawn for each visit and sent `private, no-store`. Rollback: remove it from `ENFORCED_APPS`. `apps/web/gms/e2e/csp-enforced.spec.ts` walks its pages in a production build.
  - `gaa-admin` stays Report-Only: 8 `connect-src` reports on 20 Dec, same-origin RSC prefetches of `/cap/alerts/<id>` that redirect to cap.barrels.gd (a report names the address before the redirect).
  - `gmsdash` stays Report-Only: 4 reports on 18 Dec, prefetches on the old gmsdash host redirected to gmspro.
  - `hr` and `ops` are in `ENFORCED_APPS` before their first production traffic (#2348): neither loads anything from a third party, and the evidence is a browser walk of a production build rather than a report window. `ops` has no Sentry, so its violations show only in the browser console. Rollback: remove the app from `ENFORCED_APPS` and redeploy.
  - A proxy knows a Next router fetch by `Sec-Fetch-Dest`: Next removes the `RSC` header and `_rsc` parameter before the proxy runs (`packages/ui/src/lib/full-page-only.ts`).
- Complete audit coverage across all domains. Shared HR audit and account-activation history exist; coverage is opt-in.
- Privileged MFA rollout per environment. The control exists: authenticator secrets are stored encrypted (Fernet, `AUTH_TOTP_ENCRYPTION_KEYS`; enrolment refuses to store one without a key), and `AUTH_PRIVILEGED_MFA_MODE=enforce` refuses a privileged account without an authenticator (see Privileged two-step verification). Enforcement is switched on per environment with the `AUTH_PRIVILEGED_MFA_MODE` deployment variable (`scripts/production/render-env.py` writes `disabled` when it is unset). The rollout (a named second superuser, the readiness check, then `enforce`) is tracked in #935.
- Verification of deployed Redis-backed rate limiting configuration; the implementation already supports Redis.
- A WAF or bot-protection policy. Every public host is behind the Cloudflare proxy with an origin gate (see Deployment And Infrastructure and the [Cloudflare proxy runbook](operations/cloudflare-proxy.md)); which Cloudflare security rules are switched on is a dashboard fact, not recorded here.
- A scheduled restore drill that includes the application check. Manual drills against the production backup passed on 2026-11-04 and 2026-11-09, and the scheduled drill (the 1st and 15th of each month, without the application check) passed on 1 and 15 December 2026 (`docs/operations/restore-drill.md`).
- Formal data retention and deletion policy in code for account, HR and Events data (public-form retention is implemented, see Data retention below).

Do not document these as complete controls until code or infrastructure exists.

The [secure development gap check](archive/ssdf-gap-check.md) compares the repository with the NIST SSDF and ranks further gaps. Secret scanning with push protection, Dependabot alerts and Dependabot security updates were switched on after that assessment.

## Supply-chain checks

| Check | What it does | Where results appear |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Action pinning | Every `uses:` names a 40-character commit SHA with the tag in a comment; Dependabot bumps them weekly (Mondays, grouped). | Pull request diff; `land` skill (`pre-merge.md`) |
| Dependabot | Version updates for GitHub Actions, uv, npm (pnpm), Docker and Docker Compose, all targeting `dev`: weekly on Monday 06:00 Grenada time, one grouped pull request per ecosystem (Docker and Compose share one, majors included), npm, uv and Actions majors separate. Security updates open straight away. | Pull requests |
| CodeQL (`codeql.yml`) | Static analysis of first-party TypeScript and Python (no build step) on pull requests, `dev` pushes and weekly. Skips docs-only changes, vendored `surface/` and `wis2box/`, and the generated API client. | Security tab → Code scanning |
| Secret scan (`secret-scan.yml`) | gitleaks over only the commits a pull request or `dev` push adds; fails the run on a finding. The binary is a release download checked against a pinned SHA-256. `.gitleaks.toml` allowlists reviewed placeholders. | Workflow log (redacted) |
| Image scan | Trivy before publishing; see [Image vulnerability policy](#image-vulnerability-policy). | Security tab → Code scanning (`trivy-*`) and run artifacts |
| Provenance and SBOM | Published API, web and weather images carry BuildKit provenance and SPDX SBOM attestations in their image index. Web and weather use max-mode provenance, which records build arguments; never pass a secret as a build argument. | `docker buildx imagetools inspect <image> --format '{{json .SBOM}}'` (or `.Provenance`) |
| `CODEOWNERS` | Requests the owner's review on the locks (agent hooks and settings, rulesets, `CODEOWNERS`), the backup key list and the accepted-skip lists; the file itself is the list. | Pull request reviewers |

Attestations are unsigned (no cosign) and nothing verifies them at deploy time
yet. Deploys still pin the image index digest and check revision and
environment labels.

Owner decisions, not set by the repository (GitHub secret scanning with push
protection is already on, per the gap check): confirm code scanning alerts are
visible to the owner, and choose whether
CodeQL, the secret scan and code owner review become required on the `staging`
and `main` rulesets. CodeQL skips docs-only changes, so a docs-only promotion
pull request would wait forever on it if it were required.

## Image vulnerability policy

The shared `.github/actions/scan-image` action scans the locally built image
before publishing. PR image checks use the same gate. Core web/API, migration,
and enabled weather images are covered; required branch-check names remain
unchanged. Images are built once on `dev` and promoted by digest, so staging and
production never rebuild them; the daily registry scan and `pipeline-staging.yml`
rescan the promoted digests (below). Nothing verifies provenance at deploy time.

Trivy v0.70.0 is installed through a SHA-pinned action. The full
`trivy-results.json` artifact retains every severity, unfixed criticals
included, and is the complete record. The SARIF artifact and the Security tab
hold fixable findings only (a filtered copy, `trivy-fixable.json`, is
converted); unfixed findings are not listed there and are not treated as
exceptions. The gate reads the full JSON and blocks HIGH or CRITICAL findings
with a nonempty `FixedVersion`. Scanner failures, missing/unsupported reports
and invalid policy documents fail closed. Artifact retention follows
repository defaults and is not a durable release archive.

The scanner exits zero for findings so evidence can be retained before the
separate policy step rejects the image. This does not suppress scanner errors.
SARIF upload to the Security tab is reporting; it cannot override the policy
step. The filesystem scan remains supplemental reporting.

### OS package patch dates

Rebuilding an image does not pick up a newly published OS package fix on its
own. BuildKit reuses the cached upgrade layer. Every web Dockerfile therefore
runs `apk upgrade` behind `ARG ALPINE_PATCH_DATE`, and the API's
`Dockerfile.prod` runs `apt-get upgrade` behind `ARG DEBIAN_PATCH_DATE`.
Changing the date rebuilds that layer (issue #1142).
`scripts/ci/image-patch-dates.mjs` manages the dates:

- `check`: every release Dockerfile has a valid date, and each family uses one date.
- `bump <YYYY-MM-DD> [alpine|debian|all]`: moves the dates forward, never back.
- `plan <image>=<trivy.json> ...`: applies the exception policy, then lists the
  Dockerfiles that a bump fixes (blocked OS package findings) and the findings
  that need a person (language packages). It also lists Debian version floors:
  for each blocked package, the first fixed version Trivy reports.
- `floors <plan.json>`: raises the `dpkg --compare-versions … ge` floors in the
  API Dockerfile to those versions (never lowers one) and names packages that
  have no floor line yet (issue #2622).
- `targets tags <tag>...` or `targets digests "<repo@sha256:…>..."`: the
  registry images to scan, each with its exception scope, as a workflow matrix.

`.github/workflows/image-scan-daily.yml` scans the `dev`, `staging` and
`latest` tag of every release image four times a day (04:47, 10:47, 16:47 and
22:47 UTC) from the registry
(`scan-image` with `source: remote`). When only OS packages block, it bumps the
patch date, raises the version floors and opens a fix pull request into `dev`,
or adds a commit to the open `agent/image-patch-*` pull request. It then
comments on the open `factory-landed` issue so the owner's phone gets an alert
(issue #2622). It does this with the
GitHub App named by the repository variable `IMAGE_FIX_APP_ID`, whose private
key is in the secret `IMAGE_FIX_APP_PRIVATE_KEY`. Without the App, or for
language package findings, the job fails and lists what to fix.
Every red run alerts the same phone issue: the `publish` job when it opens or
updates a fix PR, and the `alert` job for every other red path (a staging or
`latest` image blocked while dev is clean, a language package finding, a
scanner or registry error, a failed fix job). Before this, a red run with no
fix PR told nobody (17 Dec 2026), and on 18 Dec every web PR failed "Enforce
image vulnerability policy" while the one alert sat as a single bot comment.
When a PR's scan fails and its diff does not touch the failing Dockerfile,
`check-vulnerabilities.mjs` prints "base-image finding, not your change" and
links the open `agent/image-patch-*` PR (or says to run the workflow), so the
author does not chase it. The review worker (`review-worker.mjs`) comments on
the `factory-landed` issue, at most once a day per check, when
`pr-queue.mjs` reports one check failing on 3 or more open PRs
("Shared CI failure: <check>").
`pipeline-staging.yml` also scans each promoted digest before it deploys, so a
digest that has become vulnerable since its build cannot reach staging.

How the fix job limits the App:

- The App is granted Contents, Pull requests and Issues write and nothing else
  (Issues is only for the `factory-landed` alert comment). It must
  **not** have the Workflows permission (it could then rewrite workflow files),
  and it must **not** be a bypass actor on any ruleset, so its pull requests
  need the same checks and review as any other.
- The workflow requests a token limited to those two permissions
  (`permission-contents`, `permission-pull-requests`, `permission-issues`), whatever else the
  installation allows.
- The `fix` job holds no write token. It runs `image-patch-dates.mjs` and
  `check-vulnerabilities.mjs` only from a pristine `dev` checkout, which edits
  a second checkout through `IMAGE_PATCH_ROOT`; no script from a fix branch
  ever runs. It hands over a patch artifact (release Dockerfiles only) and
  outputs that the `publish` job validates against strict patterns.
- The `publish` job runs `git` and `gh` only, sets `core.hooksPath=/dev/null`,
  applies the patch, and creates the App token in its last steps. Checkouts do
  not persist credentials. Scanner text in the pull request body sits in a
  fenced block with backticks, tildes and angle brackets removed.
- It bumps dates only when a `dev` image is blocked by OS packages. A blocked
  `staging` or `latest` tag with a clean `dev` is fixed by the next promotion
  and opens no pull request. An open `agent/image-patch-*` pull request gets a
  fast-forward commit instead of a second pull request only when it is from
  this repository (not a fork), its author is the App named by the repository
  variable `IMAGE_FIX_APP_SLUG`, and it changes release Dockerfiles only;
  otherwise a fresh pull request is opened.
- Floors are refused when the fixed version has another epoch than the
  installed one or is not newer than it.
- The scan jobs check out `main`, so exceptions come from
  `.github/security/vulnerability-exceptions.json` on `main`. An exception added
  on `dev` applies to this scan only after promotion, so the daily run can stay
  red until then.

`.github/workflows/recovery-image-scan.yml` applies the same policy to the
[point-in-time recovery](operations/pitr.md) database image, which the owner publishes outside
a release, so the two scans above do not cover it. It scans the image on a pull request that
changes it, and the approved digest in `scripts/production/recovery-image.txt` on the pull
request that approves it and then daily on `main`. It opens no fix pull request; a red daily
run comments on the `factory-landed` issue.

### Exceptions

`.github/security/vulnerability-exceptions.json` starts empty. An exception
requires all of these fields:

- `scope`: exact Dockerfile path plus target, e.g. `apps/web/cms/Dockerfile#migrate`.
- `vulnerability`, `package`, `installedVersion`: exact finding identity; no wildcards.
- `reason`: documented justification and remediation tracking reference.
- `owner`: accountable person or team, chosen during review.
- `reviewedAt`, `expiresAt`: UTC timestamps such as `2026-09-08T00:00:00Z`.

Expiry must be after the current time and at most fourteen days after review.
Future review dates, expired entries and duplicates fail the policy even if the
current image does not use the entry. Remove expired entries or have a new
review; never automatically extend them. Normal protected-branch review applies
to policy changes. The validator checks metadata and scope, not the truth of a
risk-acceptance decision. No baseline finding has been silently excepted.

### API image on Debian 13 (trixie)

The production API image (`apps/api/fastapi/Dockerfile.prod`) moved from
`python:3.14-slim-bookworm` to `python:3.14-slim-trixie` because Debian 12 left
regular security support on 2026-07-11. The one renamed package is `libssl3`,
now `libssl3t64`; the other runtime packages (including WeasyPrint's Pango,
HarfBuzz and fontconfig libraries) keep their names. The minimum-version checks
now name the trixie-security builds, so the image build fails if the security
mirror cannot supply them. The earlier Debian 12 follow-up is in the
[archived September 2026 baseline review](archive/security-image-baseline-2026-09.md). CI proves the build, the vulnerability policy
(298 findings reported on trixie against 381 on bookworm) and, through the
image smoke step, that WeasyPrint renders a PDF. Compare a rendered forecast
sheet on staging before promoting: Pango and HarfBuzz are newer and line breaks
can shift. The development image (`apps/api/fastapi/Dockerfile`) and the weather
collectors image are still on Debian 12.

## Sign-in lockout and recovery caps

Issue #2342; code in `apps/api/fastapi/src/auth/lockout.py`. All of it is Redis-backed
and fails open without Redis; an outage is logged at error level and sent to Sentry once
per outage.

- **Two sign-in keys.** Wrong passwords count on (email, client address), locking at
  `LOGIN_MAX_FAILED_ATTEMPTS` (5), and on the email alone, locking the account everywhere
  at `LOGIN_MAX_FAILED_ATTEMPTS_PER_ACCOUNT` (10, the old account-wide value). Both
  count within `LOGIN_FAILURE_WINDOW_SECONDS` and lock for `LOGIN_LOCKOUT_SECONDS` (900
  each). Unknown emails count like known ones. The client address is the connecting
  address (`rate_limit.sign_in_address`), never a claimed `X-Visitor-IP`; it depends
  on `VISITOR_IP_PROXY_HOPS` being right for the edge (2 behind Cloudflare). A wrong
  value puts every visitor on one address, and five wrong passwords then lock that
  email for everyone.
- **Signed-in proofs.** Changing the password, turning off two-step verification,
  replacing recovery codes and changing the email count on the fixed address
  `SIGNED_IN`, so a stolen session gets five guesses. A later successful sign-in clears
  the account count and its own address's count but **not** the `SIGNED_IN` lock, which
  expires after `LOGIN_LOCKOUT_SECONDS`.
- **Authenticator codes.** The authenticator-code lock (`factor_lockout`, per account
  id) shares `LOGIN_MAX_FAILED_ATTEMPTS`, so since #2342 it trips after 5 wrong codes
  instead of 10.
- **Residual risk: recovery cap.** `POST /auth/password/recovery` sends at most 5 mails
  per mailbox an hour. Anyone can use up a victim's 5 and silently block their password
  recovery for up to an hour (the reply never changes, by design). Code sign-in still
  works, and the same is true of the emailed-code cap.

## Account activation without email

Superusers may approve identity in person and deliver a single-use activation link directly (#3424 slice 2). Four actions have an elevated global key, none in a default role, which a superuser holds: `user.onboarding_accounts.create` (`POST /auth/onboarding/accounts`), `user.onboarding.read` (`GET /auth/onboarding/{id}`), `user.activation.revoke` (`DELETE .../activation`) and `user.verification.resend`; a holder who is not a superuser needs an MFA-passed session. Resend keeps the superuser authenticator and MFA session it always asked. Issuing a link and vouching (`admin-activate`) mint access and stay superuser-only, now with an MFA session and a fresh step-up on a console or GMS portal session (`PortalStepUpAdmin`, `require_portal_holder_step_up`, 403 `step_up_required`); a link stops working when its issuer is no longer an active superuser. Delegating them needs an issuer ceiling covering ADMIN memberships and organisation-bound grants, and separating activation from vouching (the confirm step writes the same `activated` marker `is_admin_activated` reads): a follow-up that needs design. `PATCH /auth/users/{id}`: `cms_access` needs `cms.access.assign` (elevated, MFA session and step-up for a non-superuser); deactivation (`user.accounts.deactivate` would widen access to department managers: owner decision pending), reactivation, email, password, username and `is_superuser` stay superuser-only. Role bundles and grants stay superuser-only, so nobody can hand these keys out. Tests: `tests/auth/test_onboarding_keys.py`. This establishes a password without claiming ownership of a mailbox. See [staff onboarding](operations/staff-onboarding.md) and [modular access decision](adr/0018-modular-access-and-onboarding.md). Links are hashed in storage, expire after 30 minutes, bind to the current account credentials/email and issuing administrator, and are revocable. Redemption revokes existing sessions and retains MFA. Existing approved staff exempt from email verification may enter CMS with explicit access; public accounts retain the verified-email gate.

## Sign-in code in the email subject

Owner decision, 26 Nov 2026: the subject of the emailed sign-in code starts with the code (`574554 is your Barrels code`), so mail apps can offer "Copy code". Commit `e2fa3cfc3` took the code out of the subject on 31 Oct 2026 without a recorded reason; this restores it deliberately.

- Accepted exposure: the code shows in lock-screen and notification previews. It lasts 10 minutes, works once, and five wrong guesses lock it.
- The subject is never logged, and this email never goes through the outbox or the delivery log: it is sent straight from memory (`app_service._deliver_code_email`). `send_email` must never log a subject. Test: `tests/auth/test_email_code_send_limit.py`.
- Email-change and superuser-invitation codes keep generic subjects (pinned by `tests/auth/test_code_email_subjects.py`).
- The booking code subject (`{code} is your {business} booking code`) is accepted pending owner confirmation (9 Dec 2026), for the same reason as sign-in: it expires in 10 minutes and works once. Unlike sign-in it is kept in the delivery log for 90 days.

## Privileged two-step verification

Privileged access has a separately activated MFA gate with encrypted authenticator storage, live session evidence, saved recovery codes and an operator readiness command. The API's own default is `enforce` outside local development: a superuser or privileged-permission holder with no enrolled authenticator is refused with 403 `mfa_enrolment_required` and sent to account security to enrol (issue #501). The deployment renderer still passes `disabled` unless the environment variable is set, so enforcement is switched on per environment with the `AUTH_PRIVILEGED_MFA_MODE` deployment variable (rollout tracked in #935). Known residual: a stolen password alone still lets an attacker enrol their own authenticator on an unenrolled account. Enrolment emails the account owner (detection only), and the first authenticator of a privileged account also needs a code emailed to the account (#625). That emailed code is skipped only when the setup's own session was opened by an emailed code less than 10 minutes earlier (ADR-0059 rule 2); the setup then also marks that session two-step verified once the authenticator code is checked (rule 4). Password, Google and older sessions keep the emailed code and are never upgraded. Residual risk: a session token stolen within that 10-minute window can enrol an authenticator without a second emailed code. See [rollout and recovery](operations/privileged-mfa.md).

**Who counts as privileged (ADR-0080, S1).** The list of keys that require two-step sign-in is no longer written in `privileged_mfa.py`. Each permission key declares a `risk` in its module manifest (`standard`, `elevated` or `privileged`; `PermissionDef`, `src/domain_manifest.py`), and every key that is not `standard` makes its holders privileged. Today that is the same six keys as before: `user.manage` and `app.barrels-admin.access` (`privileged`), and `cap.alert.approve`, `cap.alert.publish`, `cap.alert.publish_emergency` and `cap.library.manage` (`elevated`); `tests/auth/test_two_step_keys.py` pins the list. Raising another key's risk widens who must enrol an authenticator, so it is a reviewed change (slice S6 adds organisation owners and admins). `grant_only` and `audit_reads` are declared on every key (false) for later slices and enforce nothing yet. Organisation-key resolution also ignores keys outside the active catalogue (a module left out of `DOMAINS`), and new key names follow `<entitlement>.<resource>.<action>` with today's exceptions in a baseline that may only shrink.

## Session lookup commits inside a read

`get_active_session_by_secret` looks like a read, but when the secret belongs to a rotated session it ends the chain and commits (replay check, #2193). Callers must not hold uncommitted work in the same session when they call it. If the check hits a lock conflict twice, it queues an `auth.session_chain_end` outbox row instead. That row's dedupe key holds the replayed id and the chain's live end, plus the next free suffix when earlier rows for that key are all done or dead (not a count, so retention purging or an operator re-arm cannot cause a collision), so a later replay is never swallowed (#2294).

## Data retention (public forms and mailing lists)

Implemented by the daily ARQ job `purge_expired_data` (03:30 UTC,
`src/worker/retention.py`). It is idempotent, deletes in batches of 500 and logs
counts only, never addresses or message text.

| Data | Rule |
| ----------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `contact_message`, `contact_data_request` | Deleted 24 calendar months after closing. These tables have no status, so a request counts as closed when received and the clock is `created_at`. |
| `requests.request`, `requests.request_event`, `requests.found_item` (`description`, `disposal_note`, `handed_over_to`) (#1892) | Name, email, phone, typed answers and staff texts are removed `retention_days` after the request closed (default 180, 90 to 730, set per organisation, never longer than the form showed), or once a request is untouched for 730 days; a found item's description, note and collector's name go `retention_days` after it left; reference, kind, state and dates stay. Separate daily job `remove_expired_request_contacts` (04:20 UTC, `src/requests/jobs.py`). The organisation can export or erase one sender by email; account deletion clears requests sent from the account's verified address. |
| `carpark.fullness_record.recorded_by_user_id` | Cleared 90 days after the record by the daily job `forget_car_park_recorders` (04:35 UTC, `src/carpark/jobs.py`). How full the car park was, and when, stays with no end date. |
| `list_subscription` still `pending` | Deleted when its newest confirmation link has lapsed: 7 days after the link was sent (`SUBSCRIPTIONS_CONFIRM_TTL_DAYS`). Never confirmed, so no consent to keep. |
| `list_subscription` unsubscribed | Plaintext address nulled at unsubscribe; the row keeps `email_hash` as consent proof. Not purged. |
| `list_subscription` of a deleted account | Account deletion unsubscribes every list: pending rows are deleted, confirmed rows lose the plaintext address and keep `email_hash` (owner decision, 29 Nov 2026). |
| `outbound_email` (email delivery log) | Final rows (sent, skipped, or failed with no retry left) deleted 90 days after they were queued (owner decision, 29 Nov 2026). Unsent mail is never purged. Account deletion anonymises the person's rows at once. What stays up to 90 days after deletion: mail to other people that names the person (an invitation names who sent it), and mail to an address the account had before the one it had at deletion. |
| `organisation.invitation`, `auth.superuser_invitation` | Open invitations of both kinds addressed to a deleted account are deleted with it. Accepted and revoked organisation invitations stay as the organisation's membership history, with the address replaced by the deletion's placeholder address. A superuser invitation that ended keeps the address and the reason until it is deleted after 90 days; the reason also stays in the audit trail, as the record of why the right was given. |
| `email_suppression` | Stores only `email_hash`; kept so a bounced or complaining address is never mailed again. |
| `org.contact` | Plaintext address, name and phone kept while the organisation serves the person. Erasure (`contacts` service, organisation admin) blanks them, revokes consent and keeps `email_hash` plus `erased_at` as a tombstone. It also keeps `erased_account_hash` (#2235): a keyed HMAC-SHA256 (the server key, `EMAIL_HASH_PEPPER`, over `account:<account id>`) of the Barrels account the contact was linked to. It is not the account id and cannot be reversed without the key. Why: an order keeps the account link after erasure, and the link is what identifies the buyer on organiser reads; the hash lets those reads keep hiding an erased buyer after the account changes its email. No automatic purge yet; the organisation decides. |
| `cases.public_report` (a report sent without sign-in, #1878) | The name and contact are removed a number of months after the report is sorted, or after it arrived while nobody has sorted it: the smaller of the months stored with the report when it was saved (the form shows them) and the organisation's setting now (1 to 60, 12 until set). A longer setting later never lengthens what was promised. The row is cleared (`contact_removed_at`). The words, photo, place, time and state stay until staff remove them. A digest of the photo as sent (to tell a repeated form from a changed one) stays and goes with the photo. Daily job `remove_expired_report_contacts` (03:20 UTC, `src/cases/report_retention.py`), batched, counts only; it covers every organisation, also a suspended one. Staff with `safety.reports.delete` remove the whole content of one report at once (words, photo and place detail included; the photo object goes first, then the row is cleared); the reason is kept, the text is not, a waiting report is closed in the same step, and the copy in the case made from it goes too unless staff changed that text (the answer says which; it holds nothing of the report). The daily job leaves the case alone. The audit trail never holds a name, contact or the words; a case made from a report records that its description and location changed, not their values. |
| `account_closure` and the details of a closed account (#5140, behind `account-restore`) | The person deleted the account: it is closed, and its details are kept `ACCOUNT_RESTORE_DAYS` (default 30, owner decision 28 Dec 2026) so that they can restore it. The hourly job then anonymises the account; the person can ask for that at once. The row itself stays: account id, dates and outcome, no personal value. After a restore at a new address it can also hold `kept_authenticator` until that address is proved: an HMAC-SHA256 keyed by `EMAIL_HASH_PEPPER` over the account id, the address and the authenticator's secret, which tells none of them. Changing the pepper ends every open mark, and the account then behaves like any open account: the first code to an address nobody proved clears the authenticator. |
| `deleted_username_hold` (username of a deleted account) | Account deletion keeps the account's username, and any earlier names it still held, unavailable to everyone for 90 days (owner decision, 5 Dec 2026, #2685). The row holds only `hash_username` (HMAC-SHA256 of the lower-cased name, keyed by `EMAIL_HASH_PEPPER`, with a `username:` prefix) and an expiry: no user id, no name, no creation time. The expiry has week granularity: the first Monday 00:00 UTC after the 90 days, so the hold lasts 90 to 97 days. What a copy of the database shows: without the pepper, how many names are held and in which seven-day window each deletion fell, not the names; rows that share a window cannot be told apart, and a window with one deletion can be matched to its `account_deletion` audit row, which yields only an opaque hash. With the pepper as well, a guessed name can be tested against the table (which is what refusing the name requires), and in a window with one deletion a confirmed guess names that account. The opt-in full erase on deletion does not remove the hold; the hash stays until its expiry. The name is free again from the expiry (compared in SQL); the daily purge then deletes the row, and expired `held_username` rows with it. Rotating or losing the pepper frees the held names early. Fixed (#2692, owner decision 5 Dec 2026): account deletion replaces the old and new names in the account's username audit rows (`username_chosen`, `username_changed`, `username_admin`) with `[redacted]` in the same transaction; the rows, actions, actors and times stay. Migration `redactusernames20261206` did the same, once and idempotently, for accounts deleted earlier (data-changing, no downgrade: the names are not kept). |
| `user.date_of_birth` and `user.date_of_birth_ever_set` (optional date of birth, ADR-0085 section 5, #3425) | Optional, never asked at sign-up; no date means the kid-safe defaults, and so does under 13 (Grenada time). Seen only by the person (`GET`/`PATCH /auth/users/me/profile`) and by holders of `user.date_of_birth.read` (`GET /auth/admin/people/{id}/date-of-birth`, privileged: two-step sign-in and a fresh step-up, each view audited, 20 a minute); never public, never in Sentry or analytics, never in an audit payload (audit rows record `added`, `moved_later`, `removed`, `viewed`, `staff_set`, `staff_added`, `staff_readded` and a staff reason, no date). The person can only move it later or remove it; an earlier date or a re-add after removal needs `user.date_of_birth.override` (privileged, step-up, audited, reason required). `date_of_birth_ever_set` is a boolean marker that a date was once set: it holds no date and nobody but staff-run code can clear it. Account deletion sets the date to null and keeps the marker. Excluded from the HR account-contact history (only `contact_phone` is tracked). Tests: `tests/auth/test_date_of_birth.py`. |
| `user.address_line_1`, `address_line_2`, `address_town`, `address_parish` (the person's own postal address in Grenada, #3427) | Optional, never asked at sign-up; asked in the account app's onboarding (`/welcome?step=address`, skippable) and edited at `/profile/address`. Parish is one of Grenada's six parishes, Carriacou or Petite Martinique; the country is always Grenada and is not stored. Seen only by the person (`GET`/`PATCH /auth/users/me/profile`, `me` zone); never public, never in Sentry or analytics, never shared with a business without the person's say-so. Saved as a whole; null removes it. An edit writes an `account_profile` audit row that says the address was `added`, `changed` or `removed` and holds no address text (like the date of birth). Account deletion sets the four columns to null in `_anonymise_fields` and again in the Core `update(User)` of `delete_user` (with `middle_name`, `title` and `date_of_birth`, so an edit committed after the deletion read the row cannot survive), always, with no retention period. Separate from the HR employee address (`hr.user_address`, kept for former staff per the rule below); the HR account-contact history tracks only `contact_phone`, so these columns are not copied there. Tests: `tests/auth/test_account_address.py`. |
| `auth_challenge` (emailed links and codes) | Rows that ended over 7 days ago are deleted by the daily purge, with or without an account. Every reader treats an ended token like a missing one, so the purge changes no answer. Account deletion deletes the rows of the account and the rows that carry only its address (sign-in links, newsletter confirmations). Tests: `tests/worker/test_retention.py`, `tests/auth/test_deletion_leaves_nothing.py`. |
| `username_rename` (log of a username a migration changed) | One row per account whose username a migration changed: the case clashes of #2680, and #2693, which trimmed whitespace from the start and end of older usernames and held names (the older account of a clash keeps the name, the other gets a suffix from its id and a free choice). The row holds the account id, the original name and the new one, in plain text, so the #2680 downgrade can restore a name. Account deletion deletes the account's row (#2693, both deletion routes). The daily purge deletes the row of any anonymised account that still has one (a deletion by the previous release while a deploy rolled). The #2693 migration deleted the rows of accounts anonymised before it (those whose username is the `deleted-` placeholder). The row of a living account is kept: there is no purge and no expiry. Since #2693 the database refuses a username or held name that starts or ends with whitespace (every character Python's `str.strip()` removes), so a stored name always equals the trimmed form a claim is compared with. |
| `terms_acceptance` (agreement to the Terms and Privacy Notice) | One row per agreement: account id, versions, source and time, no personal value. Kept after account deletion, tied only to the anonymised account id, as the evidence that the person agreed to the Terms (Electronic Transactions Act). Not purged; a retention period is a decision for the owner (#3419). |
| `audit_entry` name and email edits (`account_profile`, `account_email`, #2906) | Every edit of an account's name, middle name, title or email writes a row (a postal address edit writes a row with the word `added`, `changed` or `removed` and no address) under the account (the person's own edit, or an administrator's), with the old and new values stored as `sensitive` (masked without `audit.view_sensitive`). The phone is never copied. Account deletion replaces every old and new value in these rows with `[redacted]` in the same transaction (as for usernames, #2692); the rows, fields, actors and times stay. The HR audit history of what deletion clears (#3532) is redacted the same way in the same transaction: the account phone (`account_contact` `contact_phone`, `redact_phone_audit`); the address in `account_activation` rows, the photo description (`alt_text`) in `profile_image` rows (`redact_address_audit`) and the address in `organisation_invitation` rows of any organisation (`redact_invitation_audit`: the invitations that the deletion erased, and rows of earlier ones found by the address inside `changes` narrowed by entity and record type, and only where the change is exactly that address); and, in HR's deletion step (`src/hr/account_deletion.py`), `user_profile` phone, emergency contact, gender and nationality always, plus date of birth and `user_address` values when deletion removes them (kept with the employment record for a person who has one). HR's step also clears the phone on leave requests and parking permits and the roster name, and redacts their audit copies the same way (`src/hr/account_deletion.py`); the address typed for a leave follows the home address, and the six-year job clears it and its audit copies (`src/hr/retention.py`). Tests: `tests/hr/test_account_deletion_contact_details.py`. Other fields in a row and other people's rows are untouched. Every redaction goes through `audit.service.redact_changes`, the only rewrite the `audit_entry` trigger allows (#2920: only values inside `changes`, same fields, in a transaction that asked for it). Accounts deleted before this change keep earlier values until a one-off clean-up (not built). Read and found to hold no name or address: the details of setup entries (`audit.service.stage_setup_entry`, entity `setup`: ids, role and grade ids, dates, counts, leave balances), the old `baseline_audit` rows (the same details), `access_review.snapshot` (ids and role names) and the payloads of the outbox topics other than mail (ids, times, amounts; the operations log and incident timeline topics carry the text the operator typed, which is about the event, not the account). |
| `audit_entry` fields tracked `without_values` (an incident person's `injury_notes`, `treatment` and `treated_by`, health data; a case's `description` and `location`, which can hold a stranger's words from a report; a report place's `code`, which opens its form) | The history records that the field changed, who changed it and when, and stores the word `[redacted]` in place of each value that was there (nothing where there was none); the trail outlives the record, so the values never enter it. `sensitive` masking stays for other fields. |
| `user_image` profile photo | Kept while the account exists; the person or HR can remove it at any time. Deleting the account deletes the row and the stored files. Uploads carry no EXIF or GPS metadata. |
| `page_feedback` comments | Comment nulled after 24 months; the row stays so helpful / not helpful counts do not change. |
| `bookings.customer.staff_notes` (the business's private notes about a customer) | Free text that can hold health detail (allergies). Kept while the business serves the person; staff can clear it at any time. Every saved version is kept in `bookings.customer_note_version` with who saved it (owner decision, 28 Nov 2026); erasing the contact clears the notes and deletes every version with the contact's own details. Signed-in members only: never an API key, a public page, a booking read, an email or a log line. No automatic purge; the business decides. |
| `booking-*` uploads (business logo, cover, gallery photographs) | Removing or replacing one takes it off the business's page at once. Its file is deleted by the hourly `sweep_booking_uploads` job (`src/storage/sweep.py`) once it is unreferenced and more than 24 hours old, so within 25 hours of removal. Its address stops opening sooner: `GET /storage/public/{id}` refuses an unreferenced `booking-*` upload more than an hour after it was uploaded (#2014), so the address stops working within about an hour of removal at worst (the preview window plus up to 5 minutes of cached redirect and signed link). |
| `bookings.booking` manage link hashes (`manage_token_hash`, `manage_secret_hash`) | Both cleared 90 days after the booking ends, so every old manage link stops working. Daily Bookings job `clear_old_booking_manage_tokens` (03:35 UTC, `src/bookings/retention.py`), batched, counts only. |
| `janitorial-photo` uploads with no `proof_photos` row (a cleaner's photo whose attach failed for good, #3590) | The object and its `org_uploads` row are deleted by the hourly `sweep_janitor_photos` job (`src/janitorial/photo_sweep.py`, minute 40) once complete and more than 24 hours old from both creation and completion (the phone outbox gives up after 12 hours). System-wide: any contractor or organisation. Photos attached to a visit or problem are kept; other upload purposes are untouched. A run is skipped, and reported failed, when the janitorial database looks empty or wrong. Logs counts only. |
| `janitorial.shift_clock_ins` (cleaner clock-in on a shift, #2892) | No period agreed yet: kept indefinitely, no purge job, until the data owner (GAA) decides one (open item of #2892). A claim, not proof of presence (no location). Holds the staff id, the server time and optional phone time; no name. |

Address hash: `hash_email` = HMAC-SHA256 keyed by the `EMAIL_HASH_PEPPER`
secret over the stripped, lower-cased address, hex encoded. Pending and
confirmed subscriptions keep the plaintext address (needed to send) plus the
hash.

Legacy rows written before the hash columns existed keep their plaintext until
the separate, destructive "step 2" data migration runs (backfill hashes with the
production pepper, null plaintext of suppressed and unsubscribed rows, drop the
plaintext suppression column). Step 2 is irreversible and must follow a verified
backup; it is not part of revision `emailhash20261018`. Until then the code
matches both hash and plaintext, and hashes a legacy row the first time it is
touched.

Not covered by the purge: `outbound_email` rows (they hold recipient addresses and
rendered content after sending) and Events or account data. Both need an owner
retention decision.

Privacy notices: `/privacy` on gms, mbia, signal and events, and the privacy
partial on barrels.gd. Copy is marked for owner review.

## Account deletion (anonymisation)

**Account deletion is anonymisation (ADR-0058 section 7, #1375):** `service.delete_user` (used by `DELETE /auth/users/me` and `DELETE /auth/users/{id}`) never removes the `user` row, since 90+ foreign keys reference it with no cascade. It deactivates the account, replaces the personal fields (`_anonymise_fields`: placeholder email and username on `example.com`, no postal address, a non-matching password hash, no phone, no authenticator, no recovery codes), and revokes sessions, Google sign-ins, remembered devices and API keys (`app_service.revoke_access_material`). It removes role links, ends live role assignments, marks memberships `removed` and revokes their grants, deletes challenges (also the link sign-in and newsletter tokens sent to its address before any sign-in, matched on the trimmed lower-case address), the photo row, notifications and notification preferences, revokes the staff credential and cancels open redemption codes (`rewards.service.cancel_open_redemptions`). It unlinks business contacts (ADR-0058). The username and the names the account still held stay unavailable to everyone for 90 to 97 days as keyed hashes with no user id (`usernames.hold_for_deleted_account`, #2685); what the rows reveal, and the username audit rows that deletion does not redact (#2692), are under Data retention. HR records, the ledger and audit keep their rows and point at the anonymous id. HR's step also deletes the saved signature picture (`hr.saved_signature`); signed documents keep their own copy and still render and verify (`tests/hr/test_account_deletion_signature.py`). A parking permit loses the holder's phone, and the name of who collected the decal when it is exactly the holder's own; anybody else's name stays. A permit can move to somebody else: only the values from the time the person held it go, on the permit and in its audit trail, for the holder of today as for an earlier one (`hr/personal_audit.py`, `last_written_by` and `redact_while_held`); the own name of today's holder goes whenever it was typed. Other people's notices about the person's requests (HR and stores) stay with their link and lose their words, and a notice the person wrote to colleagues stays without the name (`notifications/named_people.py`): both are found by the record they point to, never by a name in the text. What is written at the same moment takes turns with the deletion (the account lock, `organisations/grants.py`): something the person saves, a leave request, absentee report, status report, shift exchange or parking permit of theirs, a permit filed for them, a requisition or a notice they send waits and is then refused. The deletion does not close their open requests. In HR a superuser or an approver named on the step can still decide, and an approver by role is refused, as for anybody whose employment has ended; the stores approvers of the department can still decide a requisition. The notices read the name anew. The daily reminders share one lock with it (`named_people.hold_for_a_sweep`): the deletion waits for a running sweep up to five seconds, then answers 503. HR personal details follow the owner's per-field rule: emergency contact, phone, gender and nationality are always cleared; date of birth and the address are kept for a person who has or had an employment record (6 years after employment ends, provisional pending GAA; clean-up tracked separately) and deleted otherwise. Product clean-up (HR personal details, Bookings closing a business whose last owner leaves, Ticketing releasing Scanner access the deletion ended, Events social data, the Rewards leaderboard opt-ins and their public alias) runs as each module's manifest `account_deletion` step (`src/auth/account_deletion.py`, #2873); a module that keeps personal data must list one, or the data outlives the account. It writes an `account_deletion` audit row with no personal value, naming the actor (the superuser on the admin route, the account itself on self-deletion, also after the redemption reversal). A replay on an already-anonymised account (`is_anonymised`, strict: inactive, the fixed `ANONYMISED_PASSWORD_MARKER` in `hashed_password` and the placeholder email and username; a person cannot set any of them; `verify_password` answers False for it without raising) returns without a second pass or audit row; an account someone else deactivated with a placeholder email still gets the full deletion. The placeholder form (`src/auth/placeholders.py`: `deleted-<token>@example.com`, username `deleted-…`) is refused on every write that sets an email or username (sign-up, `update_user_me`, `update_user`, `create_user`, activation `create_account`). `rewards.confirm_redemption` refuses a code whose account is inactive. Self-deletion is refused with 403 while any employment record has not ended (`require_no_live_employment`: end date null or today or later, whatever the status, so an INACTIVE record with no end date blocks; owner decision 14 Nov 2026); the superuser route is unchanged. A former employee can still do it: the account app's role (`account-member`, `policy.ACCOUNT_APP_ROLE`) is not a staff role, so ending employment never ends it, as an assignment of any scope or as a plain link (`access.effective_roles`, `eligibility.eligible_user_ids_for_app`, `assignments.end_assignments_for_employment`), and the skipped Join grant on the account app ignores employment (#2361). Every other role still ends with employment. Tests: `tests/auth/test_account_app.py`. Not scrubbed, by design: the business's own contact record (email, phone, name). Events (`src/events/account_deletion.py`, #1318) deletes the member profile (so the handle, name, headline, bio, parish and interests are no longer found by handle, in suggestions, member lists or "going" previews), RSVPs, saved events, follows, legacy organiser membership, connections both ways, blocks the person made, group and thread membership, and direct conversations nobody is left in; messages in conversations others are still in and group announcements keep their row and anonymous author id but read a fixed placeholder; suggestions lose the submitter. Kept: organisers' events, orders, tickets, admissions, refunds and Scan records (buyer details go through the contact erasure), blocks other people made, moderation reports (retention not decided), and the id-only history and audit rows. Accounts deleted before #1318 keep their Events rows until a backfill runs (not built). wxproducts (separate weather database) queues an outbox job in the deletion transaction (`wxproducts.clear_draft_names`, `src/wxproducts/account_deletion.py`) that clears the name older aviation drafts stored; it retries and dead-letters like any outbox row. New product content stores the forecaster as `forecasterId` and every read resolves the name (#3423), so a deleted account's byline reads "Former staff member" (no name or a failed lookup reads "GMS forecaster", never an email). Bylines resolve at read time, so a rename changes past bylines: an accepted trade-off for not storing names. Data that outlives the account: the `forecaster` name inside product content written before #3423 and the legacy `actor_name` on the append-only revision trails (names written before migrations 0007/0008, which only the migration-owner database role can change); the trails otherwise hold the anonymous account id. Pre-FastAPI rows whose `actor_id` is not this account's UUID cannot be tied to an account and are not matched. Tests: `tests/auth/test_account_anonymisation.py`, `tests/auth/test_account_lifecycle.py::test_account_with_rewards_history_can_be_deleted`, `tests/events/test_account_deletion.py`.

## Passkeys as two-step for staff

ADR-0082 decision 6 (#3095), behind the `passkeys` flag. A passkey with user verification satisfies the privileged two-step rule for staff who are **not superusers**; superusers keep the authenticator app (`has_authenticator`, `require_superuser_mfa` and superuser step-up never count a passkey, so a synced Google passkey plus Google sign-in cannot put both factors behind one account).

- **Stamp.** `session.mfa_method` is `totp` (authenticator app or recovery code; NULL on a stamp older than the column reads as `totp`) or `passkey`, with `mfa_credential_id` naming the passkey. `create_session` sets `totp` wherever `mfa_verified_at` is set without a passkey; rotation and handoff carry method and credential. A passkey sign-in on a privileged account sets the stamp, so `require_mfa_session` passes with no code. A registered passkey counts as enrolled there, so the "Set up two-step verification" 403 no longer shows (`second_factor.has_passkey_factor`). The app gates (`_require_app_authenticator`, `app_refuses`, `user_for_app`) accept it for privileged staff too.
- **After a code, Google or password sign-in** the account session has no stamp. `POST /auth/passkeys/second-step/options` and `/verify` take a user-verified assertion of one of that person's passkeys and stamp the session; the challenge row carries the user and the session, so another account's passkey or another session never completes it. A wrong answer counts on the same per-account factor lockout as a wrong authenticator code (429 when locked). `POST /auth/passkeys/second-step/recovery` takes one unused recovery code when the passkey is lost. An emailed code, a password or the "confirm it's you" proof never gives the stamp.
- **Step-up across hosts.** The passkey origin stays `https://auth.barrels.gd`. The admin session calls `POST /auth/passkeys/step-up/requests` (needs two-step; superusers refused) and gets a single-use five-minute request id bound to that session and person, with the return address stored server-side. The auth page names the app and action (`/step-up/describe`), the signed-in auth account must be the same person (`/step-up/options`, `/step-up/verify`), and the request is marked verified with the passkey used. The admin session redeems it once (`/step-up/redeem`): same session, same person, verified, passkey still active (credential row locked `FOR SHARE`). Every failure of any step uses the request up. `require_step_up` refuses a stamp with no `step_up_credential_id` for an account with no authenticator app, so a confirm-identity stamp is not a passkey step-up.
- **The request names a registered action key** (`change_access`, `change_users`, `change_secrets`, `move_money`, `other_admin`); the approval page shows fixed wording for it and an unknown key is refused (422), so a stolen admin session cannot word the prompt.
- **A mailbox alone never adds a factor.** Whatever `AUTH_PRIVILEGED_MFA_MODE` says, an account that already has a second factor (authenticator app, or a passkey for privileged non-superusers) needs a session that passed two-step to add a passkey or enrol an authenticator app (403 `two_step_session_required`). A code sign-in to the ticketing app by a passkey-only person is refused with the authenticator-required message; they use the account session and the handoff.
- **Removing a passkey** ends the sessions it opened or stamped, clears the stamps it gave (`mfa_credential_id`, `step_up_credential_id`), and uses up the requests it verified. A privileged account that is not a superuser cannot remove its last second factor (409). Disabling the authenticator app keeps passkey-stamped sessions and the recovery codes.
- **Audit.** `passkey_second_step`, `step_up_requested`, `passkey_step_up`, `step_up` (redeem), `recovery_code_used`, `passkey_failed`, with the credential row id and nothing from the credential.

Tests: `tests/auth/test_passkey_two_step.py`, `tests/auth/test_passkeys.py`.

## Step-up for admin actions

ADR-0070 section 3. `POST /api/v1/auth/sessions/me/step-up` takes `{"code": "<authenticator code>"}` on a `barrels-admin` session that already passed two-step sign-in (`mfa_verified_at`). Recovery codes are refused. A wrong code counts on the sign-in factor lockout (`lockout.factor_lockout`, 429 when locked). Success sets `session.step_up_verified_at`; success and failure write `step_up` and `step_up_failed` `account_security` audit rows. `rotate_session` carries the stamp.

**Superuser-only on purpose (ADR-0070 section 1, lead decision 19 Dec 2026, #3424).** These stay behind `is_superuser` because moving them to a key needs a delegation ceiling and an owner decision:

- Role bundle edits (`/auth/roles`, `PUT /hr/setup/roles/{id}`): a key holder could grant themselves anything.
- Role grants and revokes: same reason; the assignment ceiling is not designed for key holders.
- Superuser invitations and `POST`/`DELETE /auth/users`: they create or remove the highest-privilege identities.
- WiPay live approval and the fee cap: money, owner decision.
- Printix/ticketing admin: a parked product with its own owner decision.
- Organisation admin-members break-glass: the recovery path must not depend on a role someone could remove.
- GAA org-chart seed: a one-off import for the client's data.
- Recovery email preview (`POST /auth/password/recovery/preview`, slice 4): no key on purpose. No app calls it, the link it renders carries a token no route redeems (tested), and it tells the caller whether an address has an account. Remove it rather than delegate it.

**Access governance reads (#3424, slice 3).** Reading who has access was superuser-only. Each read now has its own elevated global key (`require_global_permission`: a superuser holds every key, a holder who is not a superuser needs an MFA session). The five `auth.*` keys are in no default role:

| Read | Key |
| --- | --- |
| `GET /auth/access-reviews` | `auth.access_reviews.read` |
| `GET /auth/admin/roles`, `GET /auth/admin/roles/{role_id}` | `auth.role_definitions.read` |
| `GET /auth/admin/roles/{role_id}/holders` | `auth.role_holders.read` |
| `GET /auth/admin/role-assignments` | `auth.role_assignments.read` |
| `GET /auth/permissions`, `GET /auth/permissions/{permission_id}` | `auth.permissions.read` |
| `GET /auth/admin/organisations` (id and name, for the grant picker) | `organisations.platform.read`, which the default role `console-admin` holds; it already lists every organisation through `GET /organisations` |

These keys are global: they show every organisation, whichever organisation the role was granted in. Reads that show who has access (reviews, holders, assignments) write a `people_read` audit row with ids and counts only (Identify and Detect in NIST CSF 2.0). Still superuser-only: `GET /hr/setup/roles` and `GET /auth/roles/{role_id}`.

**Test email (#3424, slice 4).** `POST /utils/test-email/` was superuser-only. It now needs `operations.test_email.send`, an elevated global key in no default role (a superuser holds it; any other holder needs an MFA session). No step-up: it sends one fixed template, changes nothing and shows no secret. Because it can mail any address, it is limited to five a minute for each account and five attempts an hour to each mailbox, whoever sends (the password recovery cap, on its own key; a failed send counts, and it fails open without Redis). A send and a failed send are logged with the sender's id, never the address; a failure logs only the error class and answers 502.

Keyed gate (#3424): `require_global_permission_step_up(key)` (`src/dependencies.py`) is a declared elevated global key (`require_global_permission`: MFA session for non-superusers) plus `require_holder_step_up`: a superuser gets exactly the `StepUpAdminUser` checks, anyone else needs an MFA session and a fresh `step_up.require_step_up` stamp. Used by `POST /admin/moderation/organisers/{id}/approve` (`events.organisers.approve`) and `POST /subscriptions/admin/app-open/{app_id}` (`app_waitlists.app_open.send`); the guard test names `require_holder_step_up`. `PortalStepUpAdmin` (a superuser with an MFA session and a fresh step-up on the console or the GMS portal's `gaa-admin` session, `require_portal_holder_step_up`) gates the superuser-only activation issue and vouch routes. `StepUpAdminUser` (`src/dependencies.py`) is the superuser MFA session plus `step_up.require_step_up`: 403 with body `code="step_up_required"` when the stamp is missing or older than `AUTH_STEP_UP_MAX_AGE_MINUTES` (default 10). Every write route under `/auth/admin` (roles, role assignments, plain role links) uses it too. Gated routes are listed in `tests/auth/test_step_up.py` (`ROUTES`, `ADR_SECTION_3_REQUIRED`); a test fails if a route uses a gate and is not listed.

**"Confirm it's you" is not a step-up (#3083).** `POST /auth/users/me/confirm` (a password or emailed code, plus the authenticator code when two-step is on) writes its own stamp, `session.identity_confirmed_at`, and keeps writing `step_up_verified_at` as before. Only `identity_confirmed_at` (or a sign-in under 10 minutes old) satisfies `account_security.require_recent_sign_in`, which guards deleting the account, changing the email or password and starting two-step set-up (a code-only account adds its first password in `password_add` with the same stamp or a code emailed to the mailbox); `require_confirmation` (turning two-step off, new recovery codes) accepts only that stamp, or the password plus an authenticator or recovery code in the request body, which is how a lost authenticator is removed. An admin authenticator step-up, which a console session holds and `barrels-admin` tokens are not scoped away from, does not count for any of these, so a console session stolen inside a step-up window cannot change the password or email. A failed confirmation (wrong password, emailed code or authenticator code) writes an `identity_conf_failed` `account_security` audit row (#3159; the audit `action` column is 20 characters). A token refresh carries `identity_confirmed_at` forward unchanged (#3192), so the 10-minute window still counts from the confirmation and no second proof is asked; it never carries the step-up stamp without a factor check. Accepted: a session stolen within 10 minutes of its sign-in needs no further proof for these changes. **Bookings Studio (#3618, owner decision 11 Dec 2026):** a Studio session (`app="bookings"`) may call exactly three own-account routes, `GET /auth/users/me/security`, `POST /auth/users/me/confirm/code` and `POST /auth/users/me/confirm`, so it can prove it is the person before `PUT /bookings/org/profile` changes a payment or deposit field. They use `get_confirm_identity_user` and `CONFIRM_IDENTITY_APPS = ("account", "bookings")` in `src/dependencies.py`: the same eligibility check as `OwnAccountAnyUser`, a separate list. `OWN_ACCOUNT_APPS` stays `("account",)`, so a Studio session reads only the password and two-step flags from `/security` (no sessions, addresses or counts), and is still refused (401) on profile, photo, password, two-step, passkey, sessions and every other own-account route. The password and factor lockouts are per account, shared across apps. Tests: `tests/auth/test_account_app_session.py`, `tests/bookings/test_profile_payment_confirmation.py`.

`POST /auth/permissions` (permission create, a role definition write with no caller outside the admin console, #2368) uses `StepUpAdminUser` as well.

Role definition writes (`/auth/roles`, `PUT /hr/setup/roles/{id}`) and role assignment writes use `require_console_step_up`, or `require_assignment_step_up` for role assignments: both ask only superusers, and the second also accepts a code entered on the Barrels HR session (`hr`), where staff get their roles. A delegated non-superuser manager (`user.manage`) is never asked. A superuser on the GMS portal's own session (`gaa-admin`) steps up there with an authenticator code (the portal's prompt, `StepUpPrompt`, #4203) and is no longer exempt; the same holds for `PATCH /auth/users/{id}` (is_active, cms_access, names) and `PUT /hr/setup/product-access/{kind}`. A write that touches console access, and reactivation, need the console's own session. This never relaxes reactivating an inactive account that holds a console role or is a superuser (`PATCH /auth/users/{id}` with `is_active: true`, #3453): deactivation keeps the roles and the flag, so that needs a real step-up on an admin console session. A superuser on any other app's session, or with a token that has no session, gets 403 `step_up_required` and cannot step up.

**The access rule (ADR-0070 section 3, owner decision 2 Dec 2026).** Step-up is required on any superuser write that grants or removes access, changes who can sign in, moves money or changes secrets; plain edits (names, descriptions, slugs, kinds) are not gated. Gated by it, besides the lists above: `PUT /organisations/{id}/apps/{key}` (app entitlements; it moved from `AdminUser` to `StepUpAdminUser`, so it now also needs an enrolled authenticator and a two-step session, an intended consequence), `PATCH /organisations/{id}` when it sends `status` (even null, and beside a name edit), `POST /organisations/{id}/verify` and `/unverify`, organiser approval through the Events queue (`POST /admin/moderation/organisers/{id}/approve`, `PATCH /events/moderation/organisers/{id}`), the member writes under `/organisations/{id}/admin/members`, five Scanner writes (`POST /printix/admin/events` when it sends an `organisation_id`, `PUT .../members/{membership}/access`, `POST .../members`, `POST /printix/admin/events/{id}/pairings` which issues a scanner credential, `POST /printix/admin/events/{id}/organisation` which sets who operates an event; `PrintixGrantAdmin`), and `PATCH` and `DELETE /auth/users/{id}` for a superuser (anything beyond names and titles, and delete; `require_step_up_on_console`, so delegated `user.manage` holders are not asked, except to set `cms_access`; a GMS portal session steps up with its own code for a `PATCH` of `is_active`, `cms_access` and names, any other field and `DELETE` need the console's step-up), and, for a superuser on the console or GMS portal session, `POST /hr/org/staff` when it sends `role_ids`, `POST /auth/onboarding/{id}/sign-in-setup`, the janitorial writes about who sees records (`POST /janitorial/grants` and `/grants/{id}/revoke`, `PUT /janitorial/contractors/{id}/organisation`, `POST /janitorial/contractors` when it sends `organisationSlug`, `POST /janitorial/staff`, `PATCH /janitorial/staff/{id}` when it changes `active` or the contractor, `PATCH /janitorial/contractors/{id}` when it changes `active`, `PUT /janitorial/sites/{id}/client` and `/sites/{id}/contractors/{contractor_id}`) and an approval through `POST /models/access-requests/{id}/decision` (#2274). A superuser with no authenticator, or whose session did not use it, is not asked for a code they cannot give: the 403 says to set up two-step verification or to sign in again with it, and the janitorial staff screen links to both. `tests/auth/test_access_write_guard.py` fails on a write it sees giving access that is neither gated nor listed with a reason. A pass is not proof that no other write gives access: the test knows a grant only by its class (any named `...Grant`, and a fixed list) and a fixed list of field names, and it does not see a key named inside `service.function()` or read as `module.CONSTANT`, nor a grant made through a method, a callback, `setattr` or plain SQL. A route like that has to be checked by hand. Left ungated on purpose (each reason is in the ADR; `UNGATED_SUPERUSER_WRITES` in `tests/auth/test_step_up.py` mirrors the list and a test fails on any superuser write in organisations, printix, events, bookings, auth, webhooks-out or rewards that is neither gated nor listed): organisation create, name/slug/kind edits, organiser rejection, bookings listing approve and withdraw, webhook endpoint disable, rewards adjustments and flag resolution, Scanner event create without an organisation, close, ticket, import and pairing revoke writes, `resend-verification` and the recovery email preview. The reasons are in the ADR. The admin app turns the 403 into `?notice=step-up-required` and shows the code form (`StepUpPrompt`) on the organisation and moderation case pages.

Routes that end roles need the same step-up when an ended role is a console role (`console-*` or one carrying `app.barrels-admin.access`), with no GMS portal exception (#3307, #3344): `POST /hr/org/staff` and `PUT /hr/setup/staff/{id}` on a department transfer, `PATCH /hr/employment/{user_id}` on a transfer, a status change or setting an end date (any day), and, in the other direction, a change that makes the record live again (clearing or moving a past end date forward, or status back to ACTIVE) when a console role would come back into effect (#3347), and `POST /hr/setup/staff/{id}/offboard`. The ended roles (including legacy `user_role` links when employment stops being live) are read under the row lock and the check runs before any write. Every function that ends roles takes a required `console_guard`, or `TRUSTED` for the daily job.

Known limit: a TOTP code can be replayed inside its validity window, as at sign-in. Not changed here.
