# auth domain — agent context

**Owner:** Barrels platform. Consumed by every app through `packages/auth` and the generated client.

**Full specifications and dated decisions: `docs/api/auth-decisions.md`** (same headings as this file's old sections: account deletion, Google sign-up, sign-in setup, account apps (join and leave), connected apps, profile photos, email verification gates, staff ops keys, privileged MFA, ended employment, passwordless sign-up limits). Read the matching section before changing that behaviour.

This file holds the rules in short form. How each part works (layout, mechanics, keys, tests) is in
[`docs/api/auth-reference.md`](../../../../../docs/api/auth-reference.md): read the section for the
area you change before editing it, and update it in the same PR.

## Invariants

- **Routes:** all under `/api/v1/auth`; no new prefixes or aliases; never an email or personal data in a path. Rate-limited endpoints use `src.rate_limit.limiter`; keep limits on every new unauthenticated route; mail limits key on `rate_limit.mail_limit_address`. `X-Visitor-IP`: only redeem, mail, `request_ip`. Phone code delivery stays `disabled` in production until a provider is approved.
- **Account deletion is anonymisation (ADR-0058 s7, #1375):** `service.delete_user` never removes the `user` row; it anonymises, revokes, removes role links and audits `account_deletion`. Products clear data through `Domain.account_deletion` steps; auth imports no product. A new personal column is nulled in `_anonymise_fields` and the Core `update(User)` in `delete_user`; the rest and the download (#2921): `docs/api/auth-reference.md` → Personal data, Download your data. Any path that changes `User.email` or deletes a user calls `contacts.service.unlink_account` (#1384); a new real address also calls `totp_enrolment.ensure_email_change_allowed` and re-sets `email_verification_required`.
- **Deleting closes first while `account-restore` is on (#5140):** `DELETE /auth/users/me` calls `closures.close` (table `account_closure`), and the hourly `sweep_closed_accounts` calls `service.delete_user` after `ACCOUNT_RESTORE_DAYS`. A closed account is `is_active: false` **and** has an open closure: a new sign-in path that proves who asks calls `closures.refuse_if_closed`; a new list of people leaves out open closures; nothing but `closures.restore` opens one again. Details: `docs/api/auth-decisions.md`.
- **Passwords max 72 bytes (bcrypt 5):** every new-password field is `Annotated[str, BcryptSafe]`; login and verification fields must not use it; `verify_password` never raises.
- **Email verification never gates access** (ADR-0018): a code sign-in is the verification and sets `email_verified_at`; admin approval never sets it; staff-role and owner/admin gates accept admin-activated accounts as verified.
- **Terms:** `app_service._require_current_terms` refuses the app handoff (403 `terms_acceptance_required`) while `terms.needs_acceptance` holds, for every app except `account`; the same gate runs in app-scoped password sign-in, Google finish, phone-code verify and the account page's join. A new account needs a published version (`terms.require_given`) and gets its `TermsAcceptance` row only after sign-in completes.
- **Own-edit audit (#2906):** every profile or email edit (own or by an administrator through `update_user`) writes one `account` audit row in the same transaction; every value is `sensitive`; the phone is never copied; address rows say only `added`/`changed`/`removed`; deletion redacts the values and the HR phone history. Date of birth is never audited with its value.
- **Personal fields:** date of birth writes only through `dob.py` (later-only; staff keys `user.date_of_birth.read`/`.override`; apps read `kid_safe_defaults`, never the date). Preferred name, onboarding skip and postal address are own data through `PATCH /auth/users/me/profile`. Usernames write only through `usernames.py`.
- **What an app reads (#2541, ADR-0072):** self-service apps (not `account`) never receive the real `is_superuser` and get `phone`/`has_photo` only for granted fields (`app_consent.session_user`); an app with `profile_fields` gets no handoff code before consent (409 `app_consent_required`); Leave, role removal and deletion withdraw grants.
- **Joining (#3081):** `handoff_redeem` grants the role after its state check; staff Join records an access request; CMS cannot be joined; `account` is granted on first sign-in. Google sign-up never creates a duplicate and follows `_retire_unverified_password` and the `hd` rule.
- **Sign-in setup (`sign_in_setup.py`):** a 24-hour one-use link issued by a `user.sign_in_setup.issue` holder in scope; never a shared password; never sets `email_verified_at`; the privilege ceiling is enforced at issue and confirm; MFA-verified session required, plus a fresh step-up for a superuser (`require_step_up_on_console`); the reason is a `sensitive` audit field.
- **Step-up:** `require_step_up(app_key=, action=)` checks the session's own app and the stamp's action (`view_pay` or `other_admin`); superusers get no console exemption. Reactivating an account holding a console role, or a superuser, needs a real step-up (`require_step_up_to_reactivate`, #3453); no other path sets `is_active` true.
- **Confirm it's you (#3083):** `PATCH /users/me` (a changed email), `PATCH /users/me/password`, 2FA `setup` and `POST /users/me/email-change/code` call `require_recent_sign_in` (a sign-in or `confirm_identity` stamp under `AUTH_STEP_UP_MAX_AGE_MINUTES`; 403 `recent_sign_in_required`); 2FA `disable` and `recovery-codes` call `require_confirmation` (the confirm stamp only, no passkey stamp): a recent sign-in is deliberately refused there, because it may have used a recovery code or come before 2FA was set up. A body proof still sent is checked. **A new email is never used until proven:** the code goes to the NEW address, `PATCH` needs it as `email_code`, and the old address is told when the change completes. Never widen `OWN_ACCOUNT_APPS` or `CONFIRM_IDENTITY_APPS`.
- **Tokens:** PyJWT only; mint via `sessions.issue_access_token_for_user`, verify via `utils.decode_access_token`. App-scoped tokens carry an `app` claim: `get_current_user` refuses them; app routes use `app_user(key)`. Only a non-app-scoped account session may start a handoff; redeem needs the `client_secret` or, for a `public_client` app (ADR-0086), the PKCE `code_verifier` and `redirect_uri`. Staff routes need a fresh sign-in (403 `fresh_login_required`).
- **Privileged MFA:** `AUTH_PRIVILEGED_MFA_MODE` resolves to `enforce` outside local. **Ended employment** ends every role assignment in that organisation (every scope), except the SELF-scope `staff` role and `account-member`, which stay only while the account is active (#2361).
- **Superuser status:** only by invitation (ADR-0059), never by `POST`/`PATCH /auth/users` (403); superuser-only actions are enforced in routes. `User.cms_access` is superuser-managed.
- **Permissions:** each module declares keys in its manifest; every key passed to `require_permission` must be declared; `test_permission_catalogue_snapshot.py` freezes keys and grants; names `<entitlement>.<resource>.<action>`; a non-`standard` `risk` is two-step; `policy.can` is the one decision function (ADR-0080); `binding="organisation"` keys resolve through `organisations.grants`.
- **Scoped grants are not organisation-wide (#4255, strict):** DEPARTMENT- or SELF-scoped assignments never satisfy an organisation-wide key; only `permissions.SCOPE_BOUNDED_KEYS` (pinned by `test_scoped_grants_strict.py`) are exempt, and only when the route bounds the action by scope. Two checks count scoped roles on purpose: `is_eligible_for_app` (app access is granted at SELF scope) and `privileged_mfa.is_privileged` (a scoped holder of a privileged key still uses two-step sign-in). Add Staff grants a role at ALL scope only when it holds no bounded key, no `SCOPE_READING_KEYS` key and is not a department-authority or workflow approval role.
- **Key splits and role definitions (#3424):** `user.manage` is split into `user.accounts.create` (`POST /auth/users`, Add staff), `user.accounts.deactivate` (`PATCH` `is_active: false`; both still superuser-only), `user.roles.assign`, `user.sign_in_setup.issue` and `hr.departments.manage` (all `privileged`; a split copies every holder). Role definition writes, `POST /auth/permissions` and access-review decisions need their own elevated keys (`auth.roles.create/.update/.delete`, `auth.permissions.create`, `auth.access_reviews.decide`), an MFA session and a fresh step-up; a non-superuser may not create, rename or delete a reserved or notification-recipient role name. Role-assignment grants stay superuser/admin-only. Governance reads have their own keys (`auth.{access_reviews,role_definitions,role_holders,role_assignments,permissions}.read`; never reuse `auth.roles.read`, which `hr-admin` holds).
- **Leaked-password check holds no transaction (#2842):** `refuse_if_breached(password, session=...)` ends the transaction before it asks; call it before the first write and re-read under the lock after. Rules and test: `docs/api/auth-reference.md` → Leaked-password check.
- **Lock order (#3357, #3364):** lock the account row first, then credential rows, then session rows; never a session before its account.
- **Sign-in audit:** Google finish writes `google_sign_in`, handoff redeem `handoff_sign_in` (no secrets); a refusal for a known account writes `sign_in_failed`. A console grant is capped at the person's scheduled end date and audited `CAP_TO_END_DATE` (#3628).
- **Sign-in links (#3976):** a `code-link` challenge is spent with its code; a `browser_nonce` link finishes only in that browser (403 `other_device`); the newsletter confirmation never creates a session, account or Terms. Phone apps' `/auth/apps/{app}/email-code/*` answer 410 when `PUBLIC_CLIENT_EMAIL_CODE_ENABLED` is false.
- Activation uses hashed, expiring, one-use challenges; audit events carry no secrets (`docs/operations/staff-onboarding.md`). Step-up and passkeys as two-step (`second_factor.py`, `passkeys/two_step.py`; never for superusers): `docs/security.md`. First password: `password_add.py`; lock: `session_lock.py`.

## Read before you change

| Area | Reference section |
| --- | --- |
| Module layout, `service.py` split | What lives here |
| Deletion, passwords, verification, terms, Google, consent, joining, sign-in setup | the first two "Invariants in detail" groups |
| Profile edits, audit, date of birth, names, address | Own-edit audit; Profile fields |
| Step-up, reactivation, tokens, privileged MFA | Step-up and reactivation; Tokens and privileged MFA |
| Permissions, scoped grants, key splits, role keys | Usernames, superusers, permissions and scoped grants; Permission splits and assignable roles |
| Confirm it's you, phone apps, audit, console grants, lock order, newsletter | Further rules; Lock order; Continue link and newsletter |

## Change checklist
- New permission: declare in its module's manifest (three-part name, `risk`, `entitlement` for an organisation key) and update the snapshot.
- Session/cookie behaviour: verify `packages/auth`, `apps/web/auth` and every delegating app (root Blast-Radius).
- Route changes: `openapi.json`, client regen, `pnpm generate:api-routes`; `docs/api/contracts.md` when the behaviour is described there.
- Behaviour listed in `docs/api/auth-decisions.md`: change that doc in the same PR.

## Tests
`tests/auth/` (routers, 2FA, lockout, devices, modern auth, token TTL, user management, permission registry); `tests/profile_images/`. Related: ADR-0002, `packages/auth/AGENTS.md`, `apps/web/auth/AGENTS.md`, `docs/security.md`.

## Access control principles

Owner rule, 19 Dec 2026: roles and permissions across the repo are as modular as possible and follow NIST Cybersecurity Framework 2.0; the repo is moving toward ISO/IEC 27001:2022 controls.

- Each module registers its own small, single-purpose keys in its `register.py` (see Permissions above).
- Least privilege: grant the narrowest key and scope that does the job.
- Scoped grants are strict: DEPARTMENT or SELF never satisfies an organisation-wide check, except the test-pinned `SCOPE_BOUNDED_KEYS`.
- Every grant and scope change is audited (including data migrations).
- Access is reviewable: access reviews and effective-access views stay accurate.
- Security notes name the CSF 2.0 function they serve: Govern, Identify, Protect, Detect, Respond or Recover.
