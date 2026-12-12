# ADR-0057: A separate account app, `account.barrels.gd`

## Status

Accepted — 2026-11-13 (owner direction and answers of 13 November 2026): keep
`auth.barrels.gd` for signing in, and move the pages for managing a Barrels
account to a new app at `account.barrels.gd`. The
first feature that needs it is the profile photo upload screen (#1303); the
photo API itself is app-agnostic and ships first.

**Progress (2 December 2026): built; production sign-in reported live.** A
2 December 2026 audit reported that production sign-in is on, with `/auth/start`
handing off to `auth.barrels.gd`. That was not re-verified, and the repository
keeps no record of it. Whether `ACCOUNT_SSO_CLIENT_SECRET` is set on each host is
unconfirmed, because agents cannot read it. The app has no "Join" prompt
(`join_prompt=False`, #1335). Every page on the #2272 move list is built
(migration steps 1 to 4): profile and photo, security (two-step sign-in, recovery
codes, password, sessions), apps, access, rewards, tickets, my organisations and
the organisation rewards admin, delete my account and notification preferences,
plus My bookings (ADR-0058 slice 1). The old `auth` paths answer 308 to the
account app. #1335 was closed on 7 Dec 2026: the content security policy is
enforced on the account app (`ENFORCED_APPS` in
`packages/ui/src/lib/content-security-policy.ts`) and
`scripts/monitoring/betterstack.json` lists `account.barrels.gd/api/health`; the
shared `/api` proxy was not built and has no issue of its own. Amended by
[ADR-0072](0072-barrels-id-and-app-store.md): the Apps page becomes "Your apps and
data".

History, kept for the record: on 14 November 2026 only step 1 had shipped (v1.0.8:
the scaffold and the profile page with the photo upload), production ran with
sign-in off because the secret was not set, and staging stopped at a "Join" prompt.
On 24 November 2026 the Security page was still in the sign-in app.

## Context

`apps/web/auth` was set up as "the sole sign-in/sign-up hub … only auth flows"
(`apps/web/auth/AGENTS.md`). It now also holds the pages a person uses to
manage their account and some consumer features:

- **Sign-in flows:** sign-in, sign-up, forgot and reset password, email
  verification, activation, sign-in with an emailed code, Google
  confirmation, single sign-on hand-off (`continue`, ADR-0017), the access
  request page, signed-out, and the emailed organisation invitation link
  (`organisations/accept`).
- **Account management:** the signed-in profile view on the home page
  (`page.tsx` with `lib/profile.ts`), change password (`password`), security
  (two-step sign-in, recovery codes), sessions, my organisations, my apps
  (`apps`).
- **Consumer features:** Events tickets (`tickets`) and the rewards passport
  (`rewards`).
- **Organisation administration:** the organisation rewards admin
  (`organisations/[organisationId]/rewards/...`).

Every new account feature (profile photo, name and contact details,
notification preferences) would land in the sign-in app too.

## Evidence

- **Fact (high):** the page list above, from `apps/web/auth/src/app` on
  `origin/dev`, 13 November 2026.
- **Fact (high):** ADR-0043 decision 6 allows a new host "only when a
  product has a distinct audience, auth/session model, branding or
  deployment"; decision 4 makes cookies host-only (`Domain=` never set), so a
  second host signs in through single sign-on (`continue`, ADR-0017) like
  every other app.
- **Fact (high):** port 3018 was reserved for an unspecified
  `@barrelsgd/web-app` with no recorded plan (`docs/ports.md`).
- **Best practice (medium):** large identity providers keep the sign-in
  surface separate from account management (for example Google's
  `accounts.google.com` and `myaccount.google.com`). The sign-in surface stays
  small, strict and rarely changed, while account pages change often and
  carry richer UI.
- **Fact (high):** `account` is on the reserved identity-and-access names list
  (`docs/ports.md`, ADR-0043 decision 9). A reserved name is claimed "in the
  same change as its port and host"; this record claims it for this app,
  together with port 3018.
- **Interpretation (medium):** the sign-in pages handle passwords, codes and
  return-to targets; every unrelated page in the same app widens what a
  mistake there can reach and makes a strict Content Security Policy harder
  to keep.

## Options considered

1. **Keep everything in `auth` (status quo).** No new app or deployment. The
   sign-in app keeps growing with unrelated features, and its risk surface and
   release churn grow with it.
2. **New app `account.barrels.gd` for account management (chosen).** Sign-in
   flows stay in `auth`. Account pages move out in small PRs. Costs one more
   app to build, deploy and monitor (one container on the droplet or, if it
   needs no server code, a static build).
3. **Fold account pages into `admin` or `gms`.** Those hosts serve staff
   audiences (ADR-0043 decision 2); every Barrels account, including Events
   customers, needs account pages, so this mixes audiences.

## Decision

Adopt option 2. It meets ADR-0043 decision 6 on **deployment**: the audience
(every Barrels account) and the session model (single sign-on) are the same as
`auth`'s, but the two now need separate deployments, so the sign-in surface can
keep a small, strict, rarely changed release while account features ship
often without touching it.

- **`auth.barrels.gd` (`apps/web/auth`, port 3000) keeps only the sign-in
  flows** listed above, including the emailed invitation link, because it
  works before the person has a session on any other host.
- **`account.barrels.gd` (`apps/web/account`, `@barrelsgd/web-account`, port
  3018,** the unused `@barrelsgd/web-app` reservation, owner decision 13
  November 2026**)** holds a person's account: profile (the existing profile view moves from
  `auth`'s home page; the profile photo is new), change password, security
  (two-step sign-in, recovery codes), sessions, my organisations, and my apps. It signs in through `continue` like any other app, and asks for
  the password or a code again before security changes, as `auth` does today.
- **Events tickets and the rewards passport** move to `account` and stay there
  (owner decision 13 November 2026), like the orders page of a large
  platform's account: one place where a person manages everything.
- **The organisation rewards admin** moves to `account` under my organisations,
  next to the organisation it administers.
- Old `auth` URLs redirect to the new pages for at least one release.

## Migration

One small PR each, in order:

1. Scaffold `apps/web/account` (Next.js, the `@barrelsgd/auth` session package,
   the UI and theme packages) on port 3018 (`docs/ports.md`), a
   Dockerfile and compose service, a Traefik route on staging, the sign-in
   return-host allowlist and CORS origins. The home page shows the profile with
   the photo upload (#1303). **Shipped in v1.0.8.**
2. Move the profile view, change password, security and sessions (with
   `lib/profile.ts` and the shared `AccountLayout`), with redirects from `auth`.
3. Move my organisations and my apps, then the organisation rewards admin.
4. Move tickets and rewards.
5. Production: DNS, certificate and a Better Stack monitor, then trim
   `apps/web/auth/AGENTS.md` back to sign-in flows.

## Consequences

- The sign-in app stays small enough to review closely and to give a strict
  Content Security Policy; account features ship without touching it.
- One more app to build, deploy, monitor and keep in the port and hostname
  registries.
- People sign in once more on first visit to `account` (single sign-on makes
  it a redirect, not a new password entry).
- Links to old `auth` pages in emails and other apps must change; the
  redirects cover the gap.

## Owner answers (13 November 2026)

- Tickets and rewards stay in `account` for good; no separate consumer app is
  planned.
- Port 3018, reserved for `@barrelsgd/web-app` with no recorded plan, becomes
  `@barrelsgd/web-account`.
