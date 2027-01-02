# ADR-0070: Admin console roles and step-up

## Status

Accepted 22 Nov 2026 (owner decisions, issue #1655); partly built (checked at `dev`,
3 Dec 2026): rollout steps 1, 2, 4 and 5 are done and the admin `/roles` and `/people`
screens of step 6 exist; step 3 (second approver) is not built. Amended 2 Dec 2026:
the access rule in section 3 (#2331, #2368). Amends ADR-0039
decision 7 ("Barrels admin ... superusers only") and ADR-0059 (who can reach the
admin app; the superuser invitation now needs a recent step-up). The open
questions at the end are the owner's to settle before the matching build step.
Amended by [ADR-0080](0080-barrels-access-model.md): step-up applies to every app,
and a break-glass path is added.

## Context

`admin.barrels.gd` (`apps/web/admin`) is superuser-only. The `barrels-admin` entry in
`src/auth/apps.py` sets `superuser_only=True` and `apps/web/admin/src/lib/staff-gate.ts`
requires `user.is_superuser`. So every Barrels person who needs one tool (feature
flags, moderation, invoices) must be a superuser, which also gives them payouts,
secrets and roles. The owner decided (22 Nov 2026) that admin is the one workplace for
Barrels developers, staff, admins and superusers, split by role. The roles screen moves
there from the GMS portal (`apps/web/gaa-admin/src/app/(admin)/roles`).

Constraints:

- **Data ownership.** GAA and GMS own their staff data and Barrels processes it (owner
  direction 21 Nov 2026, amending ADR-0033). Barrels staff reading GMS people therefore
  need a purpose and a log.
- **Auth.** Staff-scope tokens are not app-scoped, so existing superuser routes keep
  working. Every check is repeated in FastAPI.
- **Clients.** The GMS portal loses its roles screen. The delegated `user.manage` API
  stays.
- **Operations.** There are few superusers today. A second-approver rule cannot work
  with one.

## Evidence

- **Facts (high confidence).**
  - `AppDefinition.allows()` is synchronous and only reads `is_superuser`. Callers:
    handoff, session exchange and refresh, account "Join" and the account app list
    (`src/auth/AGENTS.md`).
  - `require_mfa_session` only checks that `mfa_verified_at` is set. It does not check
    how recent it is.
  - A superuser holds every global key through `has_permission`. Superuser-only actions
    are enforced in routes, not by keys (auth invariant).
  - The only audit read route is `GET /audit/{entity_type}/{entity_id}`, and
    `audit_entry.action` is `varchar(20)`.
  - The admin content security policy is report-only (`apps/web/admin/next.config.ts`).
  - Payouts were superuser-only manual ledger entries (`src/payments/AGENTS.md`); now key-gated, see section 1.
  - `user_role_assignment` needs an HR organisation. Plain `user_role` links have no
    expiry.
- **Interpretation.** Best practice is least privilege by role, re-authentication before
  high-impact actions and dual control for moving money. A step-up window of minutes, not
  hours, limits what a stolen open session can do (heuristic).
- **Uncertainty.** Whether Barrels has an HR organisation for role assignments with end
  dates (not checked). Whether at least two superusers can enrol an authenticator today.
  The Cloudflare Access plan limits are the vendor's published terms and were not
  checked. Which routes the GMS portal roles screen calls was not checked.

## Options considered

1. **Keep admin superuser-only and make more superusers.** No build cost. Rejected: it
   hands money, secrets and roles to everyone in the app.
2. **One app per role (developer console, staff console).** Strong isolation, but
   several deploys, SSO secrets and duplicated navigation. Rejected: too much operating
   cost for a team this size.
3. **One app, permission-key gate, step-up and second approver (chosen).** Reuses the
   permission catalogue, the role bundles and the ADR-0050 pattern. Admission and each
   action are separate checks.

For step-up: (a) sign in again with the authenticator (no build cost, loses page state);
(b) a step-up endpoint that verifies the authenticator code and stamps the session
(chosen); (c) an authenticator code in every sensitive request body (rejected: spreads
secret handling into every route).

## Decision

### 1. Roles and keys

Roles are seeded in `DEFAULT_ROLES` and granted to nobody. A superuser grants them as
plain `user_role` links; no employment record is needed. Role names avoid the app key
`barrels-admin`.

| Role | New keys (`binding="global"`) | Existing keys |
| --- | --- | --- |
| `console-developer` | `app.barrels-admin.access`, `platform.health.read`, `platform.logs.read`, `organisations.api_keys.read` | `feature_flags.manage` |
| `console-staff` | `app.barrels-admin.access`, `moderation.organisers.read`, `moderation.organisers.decide`, `user.read.all`, `user.support.manage`, `billing.invoice.read` | none |
| `console-admin` | `app.barrels-admin.access`, `organisations.platform.manage`, `organisations.api_keys.read`, `organisations.api_keys.revoke`, `audit.entries.read` | `billing.manage` |
| `console-auditor` | `app.barrels-admin.access` | `user.read.all`, `audit.entries.read` (read-only, for the automated staging checks, #4343; no write, manage, decide, revoke or support key) |
| Superuser (`is_superuser`) | none: enforced in routes, as today | all of the above |

Superuser-only actions stay route checks with `require_superuser_mfa` plus step-up:
the Connect platform fee cap, WiPay live approval, role assignment and role
definitions, organisation secrets (the Turnstile secret and other
`ORG_SECRET_ENCRYPTION_KEYS`-backed fields), superuser invitations and Printix
(`printix.manage`, unchanged).

Payouts left that list (#3424, #3621): `payments.payouts.create` is a global, elevated key
that needs a fresh step-up even for a holder who is not a superuser, and the platform
payment reads need `payments.admin.read`. A superuser still holds both.

Role definitions left it too (#3424): creating, renaming and deleting one takes
`auth.roles.create`, `auth.roles.update` or `auth.roles.delete` with a fresh step-up, and
reading them takes `auth.role_definitions.read`. Role holders, role assignments and the
access review list have read keys of their own (`auth.role_holders.read`,
`auth.role_assignments.read`, `auth.access_reviews.read`). All are global, elevated keys in
no seeded role, and a superuser holds every one. Changing a role's permission keys and the
grant and revoke routes of the admin console (`/auth/admin/role-assignments`,
`/auth/admin/people/{user_id}/roles/{role_id}`) stay superuser-only.

Notes: `user.support.manage` covers resending invitations and issuing sign-in setup
links within the existing privilege ceiling. It never covers impersonation. No
impersonation route exists and none may be added. `billing.invoice.read` is used instead
of `billing.read` because `<product>.read` is the API-key scope pattern with
`binding="organisation"`. Every new key says "needs two-step sign-in" in its description
where step-up applies.

### 2. Staff gate

- `AppDefinition` gains `access_key: str | None`. When set, admission is "an active
  superuser, or a holder of `access_key` through `effective_roles`".
- `allows()` becomes an async `admits(session, user)` and every caller listed above moves
  to it.
- `barrels-admin` sets `access_key="app.barrels-admin.access"`,
  `require_authenticator=True` and `privileged_members=True`. Every console role is
  privileged and must have an authenticator.
- **As built (step 5):** `barrels-admin` does not set `require_authenticator=True`. That
  field applies to everyone, so it would also refuse a superuser with no authenticator
  while privileged MFA is `disabled` (a flag-off change). The code uses
  `AppDefinition.authenticator_required_of(user)` instead: `require_authenticator`, or any
  non-superuser admitted through `access_key`. Console role holders are also privileged
  for every token (`app.barrels-admin.access` is in `PRIVILEGED_PERMISSION_KEYS`), not only
  their `barrels-admin` sessions. See `docs/api/app-session-safeguards.md`.
- `superuser_only` stays in the code as the flag-off path, so the change can be undone.
  The refusal text "Barrels staff only" is unchanged.
- ADR-0059 rule 5 (skip `registration_pending`) extends to people invited as Barrels
  staff.
- The admin app's `staff-gate.ts` reads a new field on `GET /auth/staff/me` listing held
  console keys and hides navigation per key. FastAPI still re-checks every call.

### 3. Step-up

- **Endpoint.** `POST /api/v1/auth/sessions/me/step-up`. Body: an authenticator code;
  recovery codes are not accepted.
- **Rules.** Rate-limited with the sign-in lockout. Accepted on a `barrels-admin`, `hr` or
  `gaa-admin` session (#3934, #4203), or an `ops` session for Janitor access alone (#5225), that already has `mfa_verified_at`. On success it sets
  that session's own column `session.step_up_verified_at`.
- **Dependency.** `require_step_up(session, user, token, app_key="barrels-admin")`
  refuses when that timestamp is older than `AUTH_STEP_UP_MAX_AGE_MINUTES` (default 10).
  It returns 403 with body `code="step_up_required"`, the same pattern as
  `AUTHENTICATOR_REQUIRED_CODE`.
- **Admin app.** Shows a code form and returns to the same page. It never retries the
  action automatically.
- **Required on:** feature flag create, change and delete; superuser invite and revoke;
  API-key revoke; role grants and revokes; secret writes; payouts, fee cap and live
  approval (each approver steps up separately); the grant writes in the access rule
  below; and, added 2 Dec 2026 (#2368), permission create (`POST /auth/permissions`),
  which defines a key roles can carry and so is a role definition write. It uses the
  full admin console gate (`StepUpAdminUser`); a GMS portal session is refused there even
  with its own step-up, because no other client creates permissions.

#### The access rule (owner decision, 2 Dec 2026, #2331 and #2368)

A superuser write needs step-up when it **grants or removes access, changes who can
sign in, moves money or changes secrets**. A plain edit (a name, a description, a slug
or a kind) does not. One rule, applied to every route, so nobody has to guess.
Gated by the rule (each answers 403 `step_up_required` without a fresh code):

| Route | Why |
| --- | --- |
| `PUT /organisations/{id}/apps/{key}` | An app entitlement decides which apps the organisation's people can use (owner: yes). |
| `POST /auth/access-reviews/{id}` with `decision` REVOKE | Revoking removes a role assignment, which decides who has access. RETAIN stays ungated. No session is exempt: the GMS portal screen moved to the admin console (#2274). |
| `PUT /hr/setup/product-access/{kind}` | Sets which GMS grades may open an authored product. The GMS portal's own session needs its own step-up too (#4203). |
| `PATCH /organisations/{id}` that sends `status` | Suspending or reactivating decides who can sign in to the organisation. A name, slug or kind edit stays ungated. |
| `POST /organisations/{id}/verify` and `/unverify` | Verification gives an organiser publishing rights and tells its owners. |
| `POST /admin/moderation/organisers/{id}/approve`, `PATCH /events/moderation/organisers/{id}` | The same verification through the Events queue, gated so the rule cannot be walked around by using the other door. |
| `POST`, `PATCH`, `DELETE /organisations/{id}/admin/members...` | Adding, re-roling or removing a member grants or removes access to the business's data. |
| `PUT /printix/admin/organisations/{id}/members/{membership}/access`, `POST /printix/admin/organisations/{id}/members` | Printix access gives a person the gate and organiser tools. |
| `PUT /carpark/admin/organisations/{id}/members/{membership}/access`, `POST /carpark/admin/organisations/{id}/members` | Parking access lets a person record how full a car park is, or change the car parks. |
| `POST /printix/admin/events` that sends an `organisation_id` (not null) | Creating an event for an organisation gives its organisers the event, the same grant as the route below. Creation without an organisation stays ungated. |
| `POST /printix/admin/events/{id}/pairings` | Creating a pairing issues a scanner credential. Revoking one stays open (below). |
| `POST /organisations/admin/push-agents/pairing-codes` | A pairing code issues an on-site device credential for an organisation. |
| `POST /organisations/admin/push-agents/{device_id}/revoke` | Revoking ends that device's credential. |
| `POST /printix/admin/events/{id}/organisation` | It assigns which organisation's people operate an event. Event-day operations do not need it, so a code prompt costs nothing then. |
| `POST /auth/onboarding/{user_id}/admin-activate`, `POST .../activation` | Vouching for a person and issuing their activation link change who can sign in. The step-up may sit on the console or the GMS portal session (`PortalStepUpAdmin`, #3424). |
| `POST /auth/onboarding/{user_id}/sign-in-setup` | A sign-in setup link changes how a person signs in, like an activation link. A superuser steps up on the console or the GMS portal session (`require_step_up_on_console`); a delegated `user.sign_in_setup.issue` holder is not asked (section 6). |
| `POST /hr/org/staff` that sends `role_ids` | Add staff writes the same grant as `POST /auth/role-assignments`, so the same rule and the same callers, except that it does not take the Barrels HR session's code. With no roles, or an empty list, it gives only ordinary staff access and stays ungated, like `approve-registration`. |
| `PUT /hr/setup/job-roles/{grade_id}`, `POST /hr/setup/job-roles/starter`, `POST /hr/setup/staff/{user_id}/job-roles` | They decide which roles a job suggests and give or end them. A superuser steps up on the console, the GMS portal or the Barrels HR session, where these screens live (`also` in `require_step_up_on_console`). A console role still needs the console's own. |
| `POST`, `PATCH`, `DELETE /auth/role-assignments` | Barrels HR is where an organisation gives its staff their roles (owner, 2 Jan 2027), so a superuser may also step up on the HR session (`require_assignment_step_up`). Same code, same permission checks; a console role still needs the console's own, and no role definition write takes the HR session. |
| `POST /janitorial/grants` and `/janitorial/grants/{id}/revoke` | A building grant decides whose cleaning records a person sees and manages. A superuser steps up on the console, the GMS portal or the Operations session, where these screens now are (`require_access_step_up`, #5225; an Operations stamp opens the Janitor rows of this table and nothing else); a `janitorial.scope.manage` holder is not asked (section 6). |
| `PUT /janitorial/contractors/{id}/organisation`, and `POST /janitorial/contractors` that sends `organisationSlug` | The organisation decides whose members read the contractor's proof photos. Same callers as the row above. A contractor added without one gives nobody access and stays ungated. |
| `POST /janitorial/staff`, `PATCH /janitorial/staff/{id}` that changes `active` or the contractor, and `PATCH /janitorial/contractors/{id}` that changes `active` | A person uses the cleaner screens only while their staff record and its contractor are on, so each of these can open or close them. The two edits compare with the stored record: a name, role or badge number stays ungated. Same callers; a `janitorial.staff.manage` holder is not asked. |
| `PUT /janitorial/sites/{id}/client` and `/janitorial/sites/{id}/contractors/{contractor_id}` | Both links are to decide whose members may read the site's records (#2926). Nothing reads them for access yet; they are gated first so that the rule is in place when something does. Same callers. |
| `POST /models/access-requests/{id}/decision` with `approve` | Approval switches GMS Pro on for an organisation, like `PUT /organisations/{id}/apps/{key}`. Same callers; a `gmsdash.access.review` holder is not asked (section 6). A rejection gives nothing and stays ungated. |
| `PATCH`, `DELETE /auth/users/{id}` | A superuser's change to anything but names and titles (activation, email, `cms_access`, privilege fields, demotion) and a superuser's delete change who can sign in. Delegated `user.manage` holders are not asked (`require_step_up_on_console`), except to set `cms_access`, which also needs `cms.access.assign` (#3424). A GMS portal session steps up with its own code for a `PATCH` that sends nothing but `is_active`, `cms_access` and names (what its screens send, #4203); password, email, username and `is_superuser`, reactivating a superuser or a holder of a console role (#3453), and every `DELETE`, need the console's step-up. |

Left ungated, with the reason:

- `POST /organisations` (create): a new organisation has no members and no apps yet.
- `PATCH /organisations/{id}` with only name, slug or kind: a plain edit. `kind` drives no authorisation today; if it ever does, move it under the gate.
- `PUT /organisations/{id}/apps/{key}` and every other gated route now need an enrolled authenticator and a two-step session too (`StepUpAdminUser`, not `AdminUser`): an intended consequence, so a superuser without an authenticator cannot change entitlements.
- Bookings listing approve and withdraw (`/bookings/admin/businesses/{id}/listing/...`): a moderation decision on a public listing, reversible, grants no access to data.
- Webhook endpoint disable (`/webhooks-out/admin/endpoints/{id}/disable`): it only switches delivery off, which is the safe direction.
- Rewards admin adjustments and flag resolution: stamp ledger entries with their own audit trail. Rewards points are non-monetary stamps: no cash-out, payout, transfer or purchase (ADR-0030, `src/rewards/AGENTS.md`), and a redemption is an organisation-provided reward, so neither route moves funds or grants sign-in (checked in #2449).
- Widened guard scan (#2448): the guard test also covers hr, `/hr/setup`, payments, feature flags, cms, content distribution and inline `is_superuser` checks, and flags any admin write whose body names an organisation. The routes it found stay ungated, each with its reason in `WIDENED_UNGATED_WRITES` (`tests/auth/test_step_up.py`), except access-review revokes and product-access policy writes, which are gated in the table above. Three are delegated or accepted by decision: `POST /hr/setup/staff/{id}/approve-registration` and `PUT /hr/setup/staff/{id}` (a delegated HR action; the HR app cannot step up, and `StaffInput` sets department and grade but not email or roles) and `POST /auth/users` (superuser only; it accepts a password the superuser chooses, for an account with no roles). `POST /organisations` takes no owner or member field, `POST /organisations/admin/sites` is gated when it sets a secret and only configures a site, and `POST /billing/customers` (`BillingManager`) only makes an organisation billable.
- Writes that can give access (#2274): `tests/auth/test_access_write_guard.py` looks, in every module, for writes that name an account-administration or two-step key, or whose code writes a role assignment, a membership or its role, a membership or scan grant, an invitation, an app switch, a product access policy, an API key, a scanner pass, a role's permissions, superuser status or an approved registration. Each one it finds is gated or listed there with its reason. A pass is not proof that no other write gives access. The test knows a grant only by its class (any named `...Grant`, and a fixed list) and a fixed list of field names. It looks for a key in the handler, its dependencies and the helpers they call by bare name, so a key named inside `service.function()` or read as `module.CONSTANT` is not seen. It follows calls by name to a grant, four deep, so a grant made through a method, a callback, `setattr` or plain SQL is not seen. A route like that has to be checked by hand.
- Janitorial shift assignments (`POST /janitorial/shift-assignments`, `PATCH .../{id}`): planning, not access. They say where and when somebody works who can already open the cleaner screens; they open the screens to nobody, and building grants decide whose records a supervisor sees.
- Recovery email preview (`POST /auth/password/recovery/preview`): renders a preview, changes nothing. The link in it is not a working one.
- Organisation site update (`PATCH /organisations/admin/sites/{id}`): already gated when it sets a Turnstile secret; other fields are plain edits.
- Organiser rejection (`POST /admin/moderation/organisers/{id}/reject`): it keeps the
  organiser unverified, so it grants nothing.
- Printix event create (ungated only when it assigns no organisation), event close, ticket import, void and unvoid, and pairing revoke:
  event-day operations with no console screen, bounded to one event; a pairing is revoked
  in an emergency, when a code prompt must not slow the response. Revisit if a console
  screen is added.
- Sending a verification email again (`resend-verification`): it sends mail only.

### 4. Second approver

- **Table.** New `auth.privileged_approval`: `id`, `kind` (`payout`, `fee_cap`,
  `live_approval`), `payload` (JSON), `payload_sha256`, `requested_by`, `requested_at`,
  `decided_by`, `decided_at`, `status`, `expires_at` (24 hours), `reason`.
- **States.** `pending -> approved | rejected | expired | cancelled`, moved only through
  `src/auth/transitions.py`. The status column is listed in
  `tests/test_state_machine_inventory.py`.
- **Rules.** The approver is a different active superuser with a recent step-up.
  Approval executes the action in the same transaction, re-validating the payload hash
  and the current balance. It is idempotent through the ADR-0026 `Idempotency-Key`. A
  requester cannot approve, cancel-and-recreate does not reset anything and an expired
  request is never executed.
- **Routes.** `/api/v1/auth/admin/privileged-approvals` (list, create, approve, reject,
  cancel).
- **Payouts.** `payments.create_payout` is reached only from an approved request once the
  flag is on.

### 5. Audit

- **What is written.** Every console write, every step-up, every approval transition and
  every staff read of `user.read.all` details writes an `audit_entry`. Each entry carries
  the actor, the console role used, the target ids and the action. Values hold no secrets
  and no personal data.
- **Action names** fit `varchar(20)`: `step_up`, `approval_req`, `approval_ok`,
  `approval_no`, `role_grant`, `role_revoke`, `people_read`.
- **Global audit screen.** `GET /api/v1/audit/admin/entries` takes filters for actor,
  action, entity type and date range, uses keyset pagination and sorts and filters in
  SQL. Sensitive values are masked unless the reader holds `audit.view_sensitive`. It
  needs `audit.entries.read`. It is read-only; no export in this ADR.
- **Index.** Add `audit_entry (created_at, id)` if the query plan needs it (additive
  migration).

### 6. Roles screen and people

- The admin app gets `/roles` (superuser, step-up) and `/people`, which lists all people
  (`user.read.all`).
- The GMS portal keeps `/users`, scoped server-side to accounts with GMS employment or
  membership.
- The GMS portal `/roles` page is removed only at the last step. The API route for
  delegated `user.manage` role assignment is kept, so restoring client self-service is a
  UI change only.

### 7. Edge and browser

- **Cloudflare Access** (one-time PIN to Barrels email addresses) goes in front of
  `admin.barrels.gd`. Bypass `/api/health` with a service token or bypass rule so Compose
  and Better Stack monitoring keep working.
- The admin app's `src/proxy.ts` validates `Cf-Access-Jwt-Assertion` (validation only).
  Access is defence in depth and never replaces the FastAPI checks.
- **Content security policy** is enforced on admin first, after a clean report-only
  window of at least 7 days (heuristic). Other apps follow.

### 8. Rollout (additive, behind flag `admin.console_roles`, default off)

The flag key as built is `admin-console-roles`: flag keys are kebab-case (`KEY_PATTERN` in `src/feature_flags/schemas.py`), so the dotted name cannot be used.

1. Keys and roles seeded with no holders. Superuser-only route checks become
   `require_permission(key)` for the role-owned actions. Superusers still pass, so no
   behaviour changes.
2. `session.step_up_verified_at` column, the step-up endpoint and dependency, and step-up
   on superuser actions. This step is not behind the flag; it only tightens.
3. The `privileged_approval` table and routes. Payouts route through approval when the
   flag is on.
4. The audit list endpoint and the admin `/audit` screen.
5. `access_key` admission and the "invite as Barrels staff with role" flow, live when the
   flag is on. Turning the flag off returns admin to superuser-only.
6. Admin `/roles` and `/people`, the scoped GMS `/users`, then removal of GMS `/roles`
   after one release with a notice.
7. Cloudflare Access (an owner-run Cloudflare change), then CSP enforcement on admin.

Every step regenerates `openapi.json` and the client and ships with tests. Step 5 needs a
security review before merge.

## Consequences

- People get the least power that does their job, and money needs two people.
- `admits()` becomes async and touches every staff-app sign-in path: a large change
  surface that needs a security review.
- Payouts, fee cap and live approval stop if fewer than two superusers have enrolled
  authenticators. There is no break-glass path in this ADR.
- **Clients lose self-service role changes.** GMS and GAA HR admins can no longer assign
  roles in their portal and must ask Barrels. Support load rises and turnaround depends on
  Barrels. The API path stays so the screen can return.
- Barrels staff can read GMS people, so `people_read` audit rows are required to account
  to the data owner.
- Plain role links have no end date (the same gap as ADR-0050 decision 8). Removing
  someone means revoking their role by hand.
- `PermissionDef` has no hidden flag, so console keys appear in the GMS role editor and
  must be filtered out of it.

## Alternatives rejected

- Separate apps per role (operating cost).
- Superusers only (no least privilege).
- Step-up by forced re-sign-in (loses context; people learn to sign in constantly).
- Reusing the HR approval workflow for the second approval (tied to HR organisations; does
  not fit money).
- Cloudflare Access as the only gate (an edge-only control is lost if the origin is
  bypassed or misconfigured).

## Open questions for the owner

1. Who may revoke API keys: Admin as proposed, Developer, or superuser only?
2. Who reads the global audit log: Admin and Superuser as proposed, or Developer too?
3. Break-glass when only one superuser is reachable: none (payouts wait), or a
   time-delayed single approval with an alert?
4. Should GMS HR admins keep role assignment for GMS-only roles in their portal, or does
   all role assignment move to Barrels?
5. Should console roles carry end dates? That needs a Barrels HR organisation or a new
   expiry on plain links.
6. Step-up window: 10 minutes for everything, or shorter for money?
7. Cloudflare Access: any monthly cost beyond the free tier, and who is invited (Barrels
   emails only)?
