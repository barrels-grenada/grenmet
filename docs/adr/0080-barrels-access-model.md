# ADR-0080: Barrels access model: account, entitlement, permission, role, scope and audit

## Status

Accepted 7 Dec 2026 (issue #2914, part 2). The owner accepted the record the
same day and approved the recommended answers to the open questions at the end
(question 2 was settled more strictly; see below). Nothing here is built beyond
what the "Evidence" section says exists, except (checked 12 Dec 2026):
slice S1, permission metadata (risk, entitlement and `grant_only` on each key,
two-step keys derived from risk) and one `policy.can` access check (#3255,
commit 7421300b8, 9 Dec 2026); per-action permission key splits built on it, in
progress (#3424); and janitorial sites with a client organisation served by
contractor organisations (#2926 slice 2, PR #3459). Work accounts (#2925) are
not built.

Builds on:

- [ADR-0077](0077-module-boundaries.md): module boundaries;
- [ADR-0078](0078-barrels-platform-architecture.md): manifests, entitlements,
  agents, analytics copy;
- [ADR-0079](0079-airport-and-met-ecosystem.md): the airport and Met front doors.

Amends:

- [ADR-0044](0044-organisation-scoped-permissions-via-membership-grants.md):
  role bundles move into module manifests, grants gain a scope, organisations
  get their own roles;
- [ADR-0055](0055-department-grades-suggest-roles.md): a grade suggests
  organisation roles built from templates;
- [ADR-0070](0070-admin-console-roles-and-step-up.md): step-up applies to every
  app, and a break-glass path is added;
- [ADR-0018](0018-modular-access-and-onboarding.md): who must use two-step
  sign-in.

Keeps [ADR-0050](0050-barrels-staff-operations-access-to-organisations.md) (the
Barrels staff operations path) and
[ADR-0071](0071-row-level-security-backstop.md) (row-level security, still
Proposed) as they are.

### Owner decisions after this draft (7 Dec 2026)

These change the draft below; where the draft differs, they govern:

- **Work accounts (#2925).** Staff get an account owned by their organisation,
  separate from any personal Barrels account, with an account switcher in every
  app (the Microsoft and Google model). Decision 1 changes from "one account
  per person" to "an account belongs to a person or to an organisation".
  Frontline staff without email sign in with a username in their organisation
  and a texted code, or a badge QR code and PIN on shared phones.
- **Contractor organisations (#2926).** A cleaning or transport contractor is
  its own organisation and owns its staff's work accounts; a client
  organisation sees records for its own sites only. Decision 5 gains a site
  scope that spans two linked organisations.
- **Two superusers only (#2928).** The owner and one emergency account. Everyone
  else uses console roles, with risky powers switched on for a limited time with
  a reason and an alert. This settles open question 2 more strictly than
  recommended.

## Context

The owner's intent (7 Dec 2026):

- Roles and permissions follow modern best practice, belong to modules and are
  safe for a data-driven platform.
- Apps have their own names, and one Barrels account signs a person into all of
  them, the way one account works across a family of consumer apps. _Later on
  7 Dec the owner replaced this with organisation-owned work accounts and an
  account switcher (#2925, see Status)._

The first real users are Grenada Airports Authority (GAA) staff and the Grenada
Meteorological Service (GMS). GAA staff include duty managers, supervisors,
cleaners, drivers and contractor workers. GAA and GMS own their data and Barrels
processes it (ADR-0033 as amended).

ADR-0077 and ADR-0078 make every module removable and sellable on its own. An
access model that names products in the platform, or checks role names in
product code, breaks that. Access built up product by product over two years.
Most of the parts of a modern model exist, but in two parallel systems and with
scope handled differently in each module.

Constraints:

- **Data ownership.** An organisation's records are visible only inside that
  organisation, except through the audited Barrels staff paths (ADR-0050,
  ADR-0070).
- **Client compatibility.** API changes are additive. Web apps and phone apps
  use the generated client. Existing role names and keys keep working until
  each slice migrates them.
- **Operations.** One small production server. No new always-on service without
  a concrete need (ADR-0078 decision 6).
- **Frontline reality.** Cleaners and drivers use their own phones, often
  outdoors, and some are contractor workers. Sign-in must not block a shift.

The audit against the OWASP Application Security Verification Standard (ASVS) 5.0 Level 2 for #2914 (7 Dec 2026) found the sign-in base
strong and filed its gaps as #2915 to #2924, with passkeys (#960) and
row-level security (#2194) as existing issues.

## Evidence

**Facts** (read on the branch of PR #2913 and the ADRs above; 7 Dec 2026):

1. Each module declares its keys in `src/<module>/register.py` as
   `PermissionDef(key, description, binding)`. `src/domains.py`
   `permission_catalogue` refuses a key declared twice. (high; PR #2913, not
   merged when checked)
2. Roles are still listed centrally:
   - `DEFAULT_ROLES` in `src/auth/permissions.py` holds about 50 roles,
     including product roles such as `transport-driver`, `janitorial-cleaner`
     and `cap-author`;
   - `ROLE_BUNDLES` in `src/organisations/role_bundles.py` holds 14 product
     bundles. (high)
3. There are two separate assignment stores:
   - **Staff roles:** plain `user_role` links with no expiry, and
     `user_role_assignment` with scope `SELF`, `DEPARTMENT` or `ALL` and
     `effective_from`/`effective_to`, tied to an HR organisation and gated by
     live employment (`src/auth/policy.py`).
   - **Organisation access:** `org.membership` (owner, admin, member) plus
     `org.membership_grant`. Grants have expiry, revocation, the grantor and a
     revocation cascade, and nobody may grant themselves a role
     (`src/organisations/grants.py`). (high)
4. `has_permission` returns true for every global key held by a superuser, and
   false for every organisation-bound key. `can_act_on_user` returns true for a
   superuser. (high, `src/auth/policy.py`)
5. Organisation keys are intersected with the organisation's enabled
   `organisation_app` rows. The key's first segment is taken as the entitlement
   (`role_bundles.product_of_key`). Owners and admins implicitly hold every
   organisation key of every entitled product. (high, `grants.effective_keys`)
6. Confidential case keys (ADR-0069, "grant-only") are not built, so nothing yet
   keeps them out of the owner and admin bundles. (high, `src/cases/__init__.py`)
7. Scope is handled three ways:
   - HR assignment scopes, checked against the target's employment
     (`_assignment_allows_target`);
   - janitorial building grants (`src/janitorial/access.py`, where
     `janitorial.scope.manage` acts on every building);
   - membership grants, which apply to the whole organisation.

   No shared helper exists, and nothing below organisation level exists for
   organisation products. (high)
8. Janitorial and transport keys are global and are held through global roles.
   ADR-0079 decision 10 moves them to organisation entitlements. (high for the
   roles; medium for the routes, not traced)
9. Two-step sign-in:
   - It is required for "privileged" accounts: superusers and holders of six
     fixed keys in `src/auth/privileged_mfa.py` (four warning keys, `user.manage`
     and `app.barrels-admin.access`).
   - `AUTH_PRIVILEGED_MFA_MODE` enforces this outside local development.
   - Organisation owners and admins are not covered.

   (high)
10. Step-up (`session.step_up_verified_at`, 10 minutes by default through `AUTH_STEP_UP_MAX_AGE_MINUTES`) is accepted only
    on `barrels-admin` sessions (ADR-0070). (high per ADR; medium as built)
11. There is no passkey (WebAuthn) code in `src/`. (high, searched)
12. Access reviews (`src/auth/access.py`):
    - they are superuser-only;
    - they cover staff role assignments and plain links, not membership grants
      or API keys;
    - no scheduled review campaign was found.

    (high for the code read; medium for "no schedule")
13. Product code matches on role names: `notifications/service.py` picks
    recipients by role name; `ticketing/app_role.py` and `baseline/catalogue.py`
    look roles up by name. (high)
14. There is no break-glass path (ADR-0070 consequences). (high)
15. Separation of duties as decided today:
    - nobody grants or revokes their own roles;
    - a warning's author may approve it (ADR-0023 as amended);
    - an eRegister observer accepts their own observation, and review is
      optional (`docs/api/eregister-reference.md`, QC);
    - airport forecasts get a second-person check (ADR-0079);
    - payouts need a second approver (ADR-0070, not built).

    (high)
16. Organisation API keys carry `<product>.read|write` scopes, which are
    organisation-bound and never wider than their creator (ADR-0029,
    `src/organisations/api_key_scopes.py`). (high)
17. The HR organisation tree (`hr.organisation`, which #2873 slice 2 in PR
    #2882, still open, moves into a platform `staff` module) sits beside `org.organisation`. ADR-0078 names it as the
    first duplicate to remove. (high for the ADR; medium for the current link
    between the two GAA rows)

**Interpretation:**

- Binding a role to a person at a scope (who, which role, where, until when) is
  the common shape of mature access systems: cloud consoles bind roles at an
  organisation, folder or project; workforce tools bind at site or team.
  (best practice, high)
- Passkeys resist phishing in a way that authenticator-app codes and emailed
  codes do not. Current public-sector guidance asks for them for privileged
  users. (best practice, high)
- Periodic access reviews, alerted emergency access and audited reads of
  sensitive records are standard controls in security frameworks. (best
  practice, high)
- Two stores and three scope mechanisms mean every new module chooses again.
  Each choice is a chance to forget a filter. (heuristic, high)
- A separate authorisation service is not needed while every check runs inside
  one Python process against one Postgres. (heuristic, medium)

**Uncertainty:**

- Whether GAA already exists as a platform organisation with entitlements, or
  only as an HR organisation. The S4 slice needs the answer.
- How many GAA roles need a location scope (terminal, zone, building) rather
  than a unit scope. This is known only after the Sprint 4 pilot.
- Whether frontline phones support passkeys well enough. Most current Android
  and iOS phones do; GAA has not yet said which phones staff use (ADR-0079).

## Options considered

1. **Plain role-based access control (roles map to keys; scope stays inside
   each module).** This is today's model, made tidier.
   - Least work.
   - Every module keeps its own scope tables and checks, so list filtering and
     tenant isolation are re-implemented each time.
   - Roles cannot be "duty manager for terminal A".
   - Rejected: it does not meet "safe for a data-driven platform".
2. **Role-based access with scoped assignments, module-shipped role templates
   and one scope helper (chosen).**
   - Keeps the key vocabulary, the grants table and the resolver.
   - Adds a scope on each grant, organisation-defined roles and one helper that
     turns "what may this person see" into a database query filter (SQL).
   - Cost: one helper and two additive tables, plus migrating janitorial and
     transport.
   - Performance: one extra indexed query per request, cacheable per request.
   - Reversible slice by slice.
3. **An attribute-based policy engine** (Open Policy Agent, Cedar or a Python
   rules library).
   - Very expressive: time of day, on-shift, clearance level.
   - Adds a policy language, a new dependency or sidecar, and a second place
     where rules live.
   - The hard part for list screens is turning a policy into a database
     filter. That needs partial evaluation, which is complex and immature in
     Python. (guess, medium)
   - Not now. **Revisit when** organisations need rules they write themselves
     that go beyond keys and scope, for example "only while rostered on shift",
     in more than a handful of places, or when a service outside FastAPI must
     make the same decisions.
4. **A relationship-based service in the style of Google's Zanzibar**
   (OpenFGA, SpiceDB).
   - Strong for sharing single records between people and organisations, and
     for deep nested groups.
   - Needs a separate always-on service, dual writes of every relationship and
     consistency tokens. Lists come from lookup calls, not database joins.
   - Too much operating cost on one small server. (heuristic, high)
   - Not now. **Revisit when** records are routinely shared across
     organisations one record at a time (consented health copies, ADR-0062;
     shop and distributor links, ADR-0063), groups nest more than two levels,
     or a second backend service needs the same answers.

**What would change the choice of option 2:**

- A pilot shows most GAA rules depend on live attributes such as the roster or
  a certification. Option 3 then becomes worth its cost.
- Cross-organisation, record-level sharing becomes core to several products.
  Option 4 then becomes worth its cost.

## Decision

Access is decided in six layers, always in this order. Each layer has one owner
module and one helper, and no route skips a layer.

### 1. Authentication: one Barrels account

This decision is superseded by the 7 Dec work-accounts decision (#2925) in the
Status section: an account belongs to a person or to an organisation.

- One account per person signs into every Barrels app (ADR-0016, ADR-0017,
  ADR-0059, ADR-0072). Apps have their own names; the account is shared.
  _Matches today._ _Superseded by the work-accounts decision (#2925, see
  Status): an account belongs to a person or to an organisation, and every app
  has an account switcher._
- **Passkeys** (the WebAuthn standard) are added, first as a second step and
  then as a way to sign in without a password or code. _New._ This needs a
  Python dependency (open question 5).
- **Two-step sign-in follows the keys a person holds, not a fixed list.**
  - Each key declares a risk level (decision 3).
  - Anyone holding an `elevated` or `privileged` key must have two-step sign-in
    (a passkey or an authenticator app), in any organisation.
  - Organisation owners and admins count as holding every key of their
    organisation's entitled products.
  - This replaces `PRIVILEGED_PERMISSION_KEYS`, which also stops `auth` naming
    product keys (ADR-0077).
  - Frontline roles are open question 1.
- **Step-up for sensitive actions works in every app.** The ADR-0070 endpoint
  and the `step_up_verified_at` stamp extend to any app session. A key marked
  `privileged` needs a step-up no older than that window (10 minutes by default) at the moment of use.
  The ADR-0070 access rule decides what is privileged: granting or removing
  access, changing who can sign in, moving money, changing secrets, and starting
  emergency access.
- **App admission.**
  - Self-service apps keep Join and their `<app>-member` role.
  - For organisation apps (Janitor, Bus, Operations Center, HR), admission is
    derived: the person holds at least one live key of the app's modules in an
    active, entitled organisation. Nobody grants a separate sign-in role, so
    `ticketing/app_role.py`-style syncing of that role becomes unnecessary.

### 2. Entitlement: is the app switched on for this organisation

- `org.organisation_app` plus `require_org_app` (ADR-0078 decision 3).
  _Matches today._
- Each manifest declares its entitlement keys. `PRODUCTS` and `BUNDLED_WITH`
  are built from manifests (ADR-0078 build order step 2).
- Every organisation key names its entitlement explicitly in its manifest,
  instead of the resolver guessing it from the key's first segment. One module
  may own several entitlements (the case engine's programmes, ADR-0069).
- **Fail closed:**
  - an organisation key resolves to nothing while its entitlement is off
    (_matches today_);
  - a module left out of `DOMAINS` contributes no keys, and the resolver also
    intersects with the active catalogue, so a leftover database row never
    grants anything (_new, small_);
  - a key's binding (global or organisation) never depends on whether its
    module is switched on (_being fixed in PR #2913_).

### 3. Permission: keys owned and declared by modules

- Keys live in the owning module's manifest (PR #2913). _Matches once merged._
- **Naming for new keys:** `<entitlement>.<resource>.<action>`, lower case,
  exactly three parts, for example `janitorial.areas.clean` or
  `opslog.entries.write`.
  - Scope never goes in the key; new keys get no `.self` or `.department`
    endings.
  - Existing keys keep their names. Renames would touch stored roles, web
    gating and the snapshot for no safety gain.
  - A ratchet test, like `tests/test_module_boundaries.py`, holds an allowlist
    of today's nonconforming keys that may only shrink.
- **Binding:**
  - `organisation` keys mean something only inside one organisation and are
    resolved only through the organisation resolver. _Matches ADR-0044._
  - `global` keys are for Barrels platform work: the console, Events staff
    operations, moderation.
  - Global keys in product modules that serve client staff (weather, HR,
    janitorial, transport) are listed in a shrink-only allowlist. Each moves to
    `organisation` when its module is migrated.
- `PermissionDef` grows four declared fields; nothing is inferred:

  ```python
  entitlement: str | None = None       # defaults to the key's first segment
  risk: Literal["standard", "elevated", "privileged"] = "standard"
  grant_only: bool = False             # never in the implicit owner/admin set
  audit_reads: bool = False            # each read through it writes an audit row
  ```

  - `elevated`: the holder needs two-step sign-in. Examples: approving or
    publishing official products, reading other people's personal records,
    managing a unit's people.
  - `privileged`: `elevated`, plus a step-up at the moment of use.
  - `grant_only`: for confidential safety reports (ADR-0069). An organisation
    owner or admin does not hold these keys by default and must be granted them
    by name.
- The catalogue snapshot test stays the review point: adding a key or widening
  a template shows up in the diff.

### 4. Role: a job, defined per organisation, built from module templates

- **Templates ship with modules.** Each manifest declares `RoleTemplate`s with
  these fields:
  - key `<entitlement>-<name>`;
  - label and description;
  - keys;
  - binding;
  - default scope;
  - whether it is self-service.

  `DEFAULT_ROLES` and `ROLE_BUNDLES` are assembled from manifests, with the same
  names and keys. Today's Barrels default roles become templates.
- **Organisations define jobs.** A new `org.organisation_role` table holds an
  organisation's own roles: a label (for example "Duty Manager"), the templates
  it is made of and a default scope.
  - It refers to templates rather than copying their keys, so a module upgrade
    reaches existing roles. The catalogue snapshot makes any widening visible
    in code review.
  - An organisation admin builds roles only from templates of entitled modules,
    never from loose keys, with a step-up.
- **Grants.** `org.membership_grant` assigns a template or an organisation role
  to a member, at a scope, with an optional expiry.
  - Expiry is required for contractor workers and helpers.
  - The existing rules stay: no self-grants, the grantor must hold what they
    grant, and revocations cascade.
- **No role is hard-coded in a product module.** Product code checks keys, never
  role names. Notification recipients are "holders of key X in scope Y". A test
  forbids `Role.name` comparisons outside `auth` and `organisations`.
- Owner, admin and member stay as the implicit membership levels (ADR-0044).
- ADR-0055 still applies: a grade suggests organisation roles and a person
  confirms them.
- HR's `user_role_assignment` converges onto grants with ADR-0022 phase 3, not
  in this record.

### 5. Scope: which records

- **One shared scope helper**, `src/organisations/scope.py` (beside the
  resolver, which may import `auth`):
  - `scopes_for(session, actor, key)` returns the actor's scopes for a key;
  - `scope_filter(scopes, organisation_col=…, unit_col=…, location_col=…,
    owner_col=…)` returns a database filter.

  Services add the filter to their own queries. List screens, detail reads and
  writes use the same filter. A record outside scope answers 404, like a
  non-member today.
- **Scope kinds:**

  | Kind         | Records                                                 | Who supplies the hierarchy                    |
  | ------------ | ------------------------------------------------------- | --------------------------------------------- |
  | organisation | every record of the organisation                        | `organisations`                               |
  | unit         | a department or unit and the units below it             | `staff`, through a hook                       |
  | location     | a site, building, terminal or zone and what is below it | `staff` (ADR-0079 decision 8), through a hook |
  | own          | records the person made or that are about them          | the module names its owner column             |

- Existing mechanisms become callers of the helper:
  - HR's `SELF`, `DEPARTMENT` and `ALL` map to own, unit and organisation;
  - janitorial building grants map to location scope.
- **The tenant is set once.** The helper sets the request's organisation, which
  ADR-0071's per-transaction setting reuses. Row-level security is the backstop
  for organisation isolation on business tables (#2194). Application filters
  stay; finer scope (unit, location, own) stays in the helper.

### 6. Audit, reviews and emergency access

- **Recorded:**
  - grants, revocations, cascades, role and template changes, entitlement
    changes, API-key changes and every step-up (_mostly today_);
  - sign-in events: success, failure, lockout, two-step changes, password
    changes (#2916);
  - every read through an `audit_reads` key: one row per request with the
    actor, capacity, organisation, record type and record ids or the filter
    (_new_).
  - Rows hold IDs only and no personal values (ADR-0037, ADR-0070). The audit
    table is protected from update and delete at the database level (#2920).
- **Quarterly access reviews per organisation.**
  - A scheduled job (the ARQ background worker) opens a review listing every live grant,
    organisation role holder, staff role, API key and agent credential.
  - The organisation owner, or a holder of `<org>.access.review`, keeps or
    revokes each one. Revoking uses step-up.
  - Barrels staff roles are reviewed the same way by Barrels.
  - What happens when a review is ignored is open question 4.
- **Emergency (break-glass) access.**
  - A new `auth.emergency_access` record holds the requester, reason,
    organisation, template, start and an expiry of at most 4 hours.
  - It needs two-step sign-in and a step-up.
  - It alerts the owner, the other superusers and the organisation's owners by
    push and email at once.
  - Actions during it carry the capacity `emergency`, and a written review is
    due within 7 days.
  - It replaces standing reliance on the superuser bypass (open question 2).
- **Separation of duties** is one platform helper,
  `require_distinct_actor(...)`, which domains opt into.
  - Minimums are set in code: no self-grants, a second approver for money
    (ADR-0070), the second-person check on airport forecasts (ADR-0079).
  - Other rules are organisation settings that may tighten but never loosen
    the minimum. Today's owner decisions are the defaults: a warning's author
    may approve it, and an eRegister observer accepts their own observation
    with optional review.
  - A template may name templates it must not be combined with in one grant
    set.

### Machine identities, agents and analytics

- **Organisation API keys** (ADR-0029):
  - scopes are organisation keys, never wider than their creator;
  - new keys need an expiry;
  - keys appear in access reviews;
  - API keys cannot hold `privileged` keys.
- **AI agents act as the person.** An agent uses a short-lived credential for
  the user's own session, with the same keys, scopes and audit, plus the
  capacity `agent` and the agent's id (ADR-0078 decision 4). A `privileged`
  action returns `step_up_required`, and the person confirms it in an app.
  Agents never step up on their own.
- **Devices.** Gate scanners and terminal push agents get device credentials
  bound to one event or location and a fixed key set (the ADR-0060 pattern).
- **Workers and webhooks** run as the system actor, with ADR-0071's closed list
  of bypass reasons.
- **Analytics copies** (ADR-0078 decision 5):
  - every event row carries `organisation_id`, the owning module and a
    sensitivity tag (`public`, `internal`, `personal`, `confidential`);
  - organisation dashboards read through the same scope helper;
  - work across organisations uses only aggregated or anonymised rows;
  - `confidential` records (safety reports) are copied as counts only.

## Consequences

- **Easier:**
  - A new module brings its keys, templates and entitlement in one manifest.
  - GAA can define "Duty Manager, Terminal" without code.
  - Every list screen gets correct filtering from one helper.
  - Reviews and emergencies have one path.
- **Harder:**
  - Every organisation-product query must go through the scope helper.
  - Janitorial, transport and later the weather and HR modules must migrate
    their keys to organisation binding.
  - Organisation owners and admins of products with elevated keys must use
    two-step sign-in.
- **Forbidden:**
  - role-name checks in product code;
  - new keys with scope in their name;
  - new global keys in product modules outside the shrink-only allowlist;
  - templates that hold loose keys from another module;
  - impersonation (ADR-0070);
  - self-grants;
  - analytics reads that skip the organisation filter.
- **Risks:**
  - Templates referenced by roles widen when a module adds a key. The catalogue
    snapshot catches it in review.
  - Read auditing adds rows. Mitigation: one row per request, ids capped.
  - Migrating janitorial and transport must give exactly equal access. This is
    a data migration with a before-and-after comparison test.

## Migration plan

Slices S0 to S9 below are the build steps; each is one pull request. Each is additive and tested, and regenerates
`openapi.json` and the client only when it changes routes. Slices touching
`auth` or `organisations` need a security review (`risk:high`).

| Slice | With                                                                                    | What                                                                                                                                                                                                                                      | Blast radius                                                                                                                                                                                                                                      |
| ----- | --------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| S0    | #2873 slice 3 (#2883, PR #2913)                                                         | Keys in manifests; binding independent of switched-off modules.                                                                                                                                                                           | Done in that PR                                                                                                                                                                                                                                   |
| S1    | Follow-up to slice 3                                                                    | `entitlement`, `risk`, `grant_only` and `audit_reads` on `PermissionDef`; the two-step list derived from `risk` (the same six keys at first); key-naming ratchet; resolver intersects with the active catalogue                           | No route or `openapi.json` change; catalogue snapshot; `docs/security.md`; auth and organisations `AGENTS.md`                                                                                                                                     |
| S2    | #2873 slice 4 (every module self-registers)                                             | `RoleTemplate` in manifests; `DEFAULT_ROLES` and `ROLE_BUNDLES` assembled from them with the same names; role-name ratchet test                                                                                                           | No `openapi.json` change; snapshot unchanged; seeding tests                                                                                                                                                                                       |
| S3    | #2873 slice 5 (hooks, `auth → hr` first)                                                | Scope helper; `staff` supplies unit, location and employment checks through a hook, so `auth` stops importing `hr`; HR scopes and janitorial building grants call the helper; notifications pick recipients by key                        | No `openapi.json` change; module-boundary allowlist shrinks; HR, janitorial and notifications tests                                                                                                                                               |
| S4    | ADR-0078 step 2 and ADR-0079 decision 10; Sprint 4, before cleaners and drivers go live | Entitlements from manifests; janitorial and transport keys become organisation keys with templates; a data migration gives current role holders equal grants in the GAA organisation; old global roles kept for one release, then removed | Data migration (needs GAA as a platform organisation); `org.organisation_app` rows; GMS portal janitorial and transport screens; Janitor and Bus apps send `X-Barrels-Organisation`; `docs/api/contracts.md`. Owner approval: a permission change |
| S5    | Sprint 4 into January 2027                                                              | Scope on grants (`scope_kind`, `scope_ids`); `org.organisation_role`; organisation-zone role routes with step-up; contractor grants require an expiry                                                                                     | Additive migration; new routes, so `openapi.json` and the generated client change; team screens in Events, the Operations Center and HR                                                                                                           |
| S6    | January 2027                                                                            | Two-step by risk for organisation members, owners and admins; step-up in every app; passkeys as a second step, then as sign-in (#960)                                                                                                     | Auth routes and session columns; `packages/auth`, `apps/web/auth`, the account security page, the pwa-kit Me tab sign-in; new Python dependency (ask first)                                                                                       |
| S7    | January 2027                                                                            | Quarterly reviews per organisation (including API keys and agents); audited reads; emergency access with alerts; superuser bypass narrowed per open question 2                                                                            | New tables and routes; admin console and Operations Center screens; notifications                                                                                                                                                                 |
| S8    | ADR-0071 step 3 (owner decision)                                                        | Row-level security on business tables, module by module, using the helper's tenant setting (#2194)                                                                                                                                        | Migrations per module; worker bypass list                                                                                                                                                                                                         |
| S9    | ADR-0078 steps 3 and 4                                                                  | Organisation and sensitivity tags on the analytics copy; agent credentials and the `agent` capacity                                                                                                                                       | Outbox vocabulary (#2779); agent tool layer                                                                                                                                                                                                       |

## Open questions for the owner

1. **Two-step sign-in for frontline staff.** Must cleaners and drivers use two-step
   sign-in?
   _Recommended:_ no. Require it for anyone who can see other people's records
   or give access: supervisors, duty managers, HR, organisation owners and
   admins, and Barrels staff. Frontline roles that touch only their own records
   sign in with a passkey or an emailed code. Small-business owners (Bookings,
   Events) are asked, not forced, until passkeys ship, and then required.
   _Decided 7 Dec: as recommended._
2. **The superuser shortcut.** _Settled by the owner on 7 Dec: two superusers
   only (see Status)._ Superusers today pass every global check.
   _Recommended:_ keep it for Barrels platform administration. Remove it for
   client business data (GAA, GMS, businesses) once emergency access exists,
   so a superuser reaching client records does so only through a time-limited,
   alerted emergency grant.
3. **Who builds GAA's job roles.**
   _Recommended:_ GAA's own organisation admins, only from Barrels templates,
   with a step-up and a record in their audit history. Barrels support may help
   from the admin console, recorded as Barrels staff. This gives clients back
   the self-service that ADR-0070 removed, inside safe limits.
   _Decided 7 Dec: as recommended._ Each organisation's admins build job roles
   only from Barrels templates, with a step-up and an audit record.
4. **An access review nobody completes.**
   _Recommended:_ remind the reviewer at 14 days, then escalate to the
   organisation owner and Barrels admin at 30 days. Nothing is removed
   automatically in the first year. Contractor grants already end on their own
   expiry.
   _Decided 7 Dec: as recommended._
5. **Passkeys need a new Python library** (a maintained WebAuthn server
   library).
   _Recommended:_ approve one, after a security review of the library, to ship
   passkeys in January 2027 before most GAA staff are enrolled.
   _Decided 7 Dec: as recommended._ One maintained WebAuthn server library is
   approved in principle. It is named and security-reviewed in the passkeys
   issue before it is added; it is still a new Python dependency, so the
   dependency PR itself needs that review.
