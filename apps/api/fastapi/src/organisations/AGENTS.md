# organisations domain — agent context

**Owner:** Barrels platform (ADR-0022). Platform notion of "an organisation and who acts for it", independent of employment. Not a GAA/GMS module.

This file holds the rules in short form. How each part works (tables, request context, membership, control plane, entitlements, API keys, grants, team routes) is in
[`docs/api/organisations-reference.md`](../../../../../docs/api/organisations-reference.md): read the section for the
area you change before editing it, and update it in the same PR.

## Invariants

- **Tables:** `org` schema of the main database (main Alembic chain; `org` is in `TRACKED_SCHEMAS`). New organisations get immutable `org_<hex>` ids; the `slug` is the editable name. `org.organisation.id` shares the keyspace of `hr.organisation.id` (Bridge A, ADR-0022): HR create and the baseline seed write the platform row in the same transaction (`service.ensure_for_hr_organisation`); the reconciliation test stays green.
- **Service functions `flush`, never `commit`;** the caller owns the transaction (control-plane routers commit). Public schemas never expose ORM models.
- **Request context:** `OrgContext` resolves the organisation from `X-Barrels-Organisation`: missing header 400; unknown organisation or non-member 404 (same message, no existence leak); too low a role 403; suspended organisation 403. Superusers get no bypass: they act through a membership, the control plane, or on Events org-zone routes only through `require_org_permission_or_staff` (ADR-0050). A route is "organisation-isolated" only if it uses `OrgContext` **and** has a cross-organisation denial test. Routes use `AccountUser`, not `CurrentUser`.
- **Invitations:** deleting the invited account deletes its open invitations and replaces the address in accepted and revoked ones with the deletion's placeholder (`members.erase_invitations_to`); single-use, 7-day, revocable; only the SHA-256 `token_hash` is stored and the email holds the only copy of the token; accept needs the signed-in email to equal the invitation's. Admins manage members and admins; only owners invite owners or touch the owner role; the last active owner is protected (409). Path `{organisation_id}` must equal the header organisation.
- **Requests to join (`join_requests.py`):** a person types a name or code; the answer and their own list never say whether it matched, and there is no list of organisations. Asking needs a verified email and gives no access; accepting always makes a plain `member`. Two organisations with one name match nobody. No second email within 7 days, at most 10 of these emails a day to one organisation (emails count, not requests), 5 open requests, 90 days kept (nightly purge). The owners and admins answer (account or account-app session); where none exist, superusers are emailed with a link to Barrels Admin and answer there. The daily limit is counted under a lock per organisation (`_may_send`). Every answer is audited with ids, never the typed words.
- **Audit:** organisation, membership, invitation (never `token_hash`), app and grant changes are audited under `organisation` / `platform_organisation`; every entry records `actor_session` and `actor_app`. Services set the audit actor. Control-plane writes, verify and unverify, and API-key changes are audited; secrets and `key_hash` are never in audit rows.
- **Control plane** (`/organisations`, `admin/*`): global keys, all `risk="elevated"` (`organisations.platform.read`/`.manage`, `organisations.sites.manage`, `organisations.api_keys.read`/`.revoke`, `organisations.push_agents.pair`/`.revoke`/`.read`, `organisations.people_report.read`); a superuser holds them, any other holder needs an MFA session, and the former step-up routes still need a fresh step-up. Member writes in `admin_members.py` keep `require_superuser_mfa`: never loosen. The people report returns counts and account ids only, never names, emails or contact ids.
- **No product imports:** Organisations imports no product module; products register through `product_hooks` and manifest `registrations`.
- The order-settlement hook lets Fleet ask Work orders to confirm a settled version. The release holds the source lock until commit.
- The order-settlement hook lets Inspections ask Work orders to confirm a settled version. Solving a finding holds the source lock until commit.
- **Entitlements:** `require_org_app(key, minimum, session_app=)` checks membership first, then an enabled `org.organisation_app` row (403 only after membership is proven). A new product adds its key to `PRODUCTS` and grants it in its seed or migration, and declares the key in its manifest (ADR-0029). `BUNDLED_WITH` bookings to contacts; a staff switch-off records source `manual`.
- **Public sites:** Turnstile secrets are Fernet-encrypted (`ORG_SECRET_ENCRYPTION_KEYS`); APIs return only `turnstile_secret_set`; audit excludes the column; a save without keys is 503. A suspended owner's site is unknown.
- **API keys (ADR-0029):** the `bk_<prefix>_<urlsafe>` secret is returned once and never stored or listed (SHA-256 `key_hash` only); creation needs `OrgAdmin` and rejects unknown scopes (422) and un-entitled products (403); lifetime default 90 days, max 365; rotation overlaps `overlap_hours`. One generic 401 for malformed, unknown, expired or revoked keys; 403 for a suspended organisation; 429 from the shared limiter. A user JWT is a 401 on key routes.
- **Push agents:** pairing codes and `bdt_` device tokens are stored as SHA-256 only, single-use codes (at most 48 h), one-year device tokens; pairing 10/minute per address; heartbeat caps live in `_current_device`; heartbeats are never audited; `ORG_PUSH_AGENTS_ENABLED` off leaves only device list and revoke (else 404). Only the code's issuer sets a device's purpose and binding, fixed at pairing; pair and cancel lock the same code row.
- **App sessions on organisation routes (ADR-0016):** `session_app` opts a route in to one app's token; any other app's token is 401; `OrgMember`, `OrgAdmin`, `OrgOwner` stay account-only; membership, role and entitlement checks stay unchanged.
- **Membership grants (ADR-0044):** `grants.effective_keys` = owner/admin bundle plus live grants, intersected with entitled products and the active catalogue; a grantor must hold the bundle and `<product>.team.manage`; nobody grants to themselves or revokes their own grant (`SelfGrantError`, 403); expiry may not outlast the grantor's own keys (`_expiry_ceiling`); a grant whose granter is inactive gives no keys. Every grant or role change takes `grants.lock_roster` first, and the acting member's membership is re-read after the lock, so a stale caller is refused (`members.reread_actor`, #1477). Removal revokes the member's grants and cascades to grants they issued (audited `revoke_cascade`); explicit revoke is capped at 200 (409). Account deletion locks every affected roster first, in id order. `require_org_permission` never calls `has_permission`.
- **Verification:** one decision path (`service.decide_verification` / `admin_set_verified`); a reason is required, repeats are 409, every decision is audited; `verified_at` is the single "is verified" signal.
- **Team routes never expose emails** (display names only); only SQLSTATE `23505`, `40P01` and `40001` map to 409.

## Read before you change

| Area | Reference section |
| --- | --- |
| Tables, ids, bridge to HR, request context | Tables and request context |
| Members, invitations, audit, removal by sign-in | Membership and audit |
| Control plane, control-plane keys, people report, verification | Control plane and verification |
| Product hooks, record links, Events bridge, public sites | Hooks, bridges and public sites |
| Entitlements, bundled entitlements, entitlement source | Entitlements |
| API keys, push agents | API keys and push agents |
| App sessions, grants, team routes, inactive granters | Sessions, grants and team routes |

## Tests
`tests/organisations/`; the file-by-file list is in the reference (Tests).

## Related
ADR-0022, ADR-0014, ADR-0018, `docs/exec-plans/barrels-foundations-plan.md`, `docs/api/contracts.md`.

## API-key scopes are permission keys (ADR-0029)
`api_key_scopes.all_scopes()` returns only `<product>.<read|write>` pairs in the permission catalogue (`src/auth/permissions.py`); declare the key in the product's manifest when adding a product to `entitlements.PRODUCTS` (a test fails otherwise). Wire format unchanged.

**Resolver (ADR-0080, S1).** `role_bundles.product_of_key` reads the entitlement the key's manifest declares (`PermissionDef.entitlement`, equal to the first segment today). `grants.effective_keys` also intersects with the active catalogue (`ALL_PERMISSION_KEYS`): a bundle key of a module left out of `DOMAINS` resolves to nothing. `PermissionDef.grant_only` keeps a key out of implicit owner and admin access; a role bundle is wholly grant-only or wholly ordinary. Only an owner with an account session verified by two-step sign-in can give or revoke these roles, without holding the bundle.
