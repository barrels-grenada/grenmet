# ADR-0088: One people model: account, membership, employment and contact

**Owner:** Barrels platform (`organisations`, with `auth`, `staff` and `contacts`)
**Last updated:** 17 Dec 2026

## Status

Proposed 17 Dec 2026 (#3806, child of #3252). Shape only: nothing here is built,
and this record changes no code, table or route. It names the four concepts,
their owners and invariants, and the order in which today's tables converge.
The access mechanics (scoped grants, the provider seam, shadow reads) are the
#3252 architect design of 9 Dec 2026 under
[ADR-0080](0080-barrels-access-model.md) S4 and S5; this record does not
repeat or change them.

Builds on [ADR-0022](0022-platform-organisations-and-memberships.md)
(organisations and memberships, phase 3),
[ADR-0028](0028-organisation-contacts.md) (contacts),
[ADR-0044](0044-organisation-scoped-permissions-via-membership-grants.md)
(membership grants), [ADR-0055](0055-department-grades-suggest-roles.md)
(a grade suggests, never grants), [ADR-0077](0077-module-boundaries.md)
(module layers) and [ADR-0080](0080-barrels-access-model.md) (access model,
work accounts #2925, contractor organisations #2926).

## Context

The owner asked on 9 Dec 2026 (#3252) for one model of people after one kind
of organisation (#3251). Today a person can appear in an organisation in six
places, each written by a different flow, so Add staff needs four separate
steps (#3237, #3238) and "who may do what here" has two stores (ADR-0080
fact 3). The target named in #3252 is the Google Workspace, Slack and Shopify
shape: one account per person, one membership per person and organisation
carrying their roles, optional employment detail on that membership, and
contacts for people the organisation knows who may have no account.

Constraints: additive changes only until a clean release has passed (contract
steps need the owner's approval for deletion); no lockout of GAA and GMS staff;
no new personal-data copies (ADR-0028 keeps personal data in `contacts`;
ADR-0037 keeps it out of monitoring); module layers hold (`organisations`,
`auth`, `staff` and `contacts` are platform; HR, Events, Janitorial and
Bookings are products and reach platform tables through hooks).

## Evidence

**Facts** (read on `origin/dev` at 612ac87c5, 17 Dec 2026):

1. `auth.user` is the account: unique `username`, `is_active`,
   `is_superuser` (`src/auth/models.py`). (high)
2. `org.membership` holds organisation, user, role `owner|admin|member` and
   status `active|invited|removed`, unique per organisation and user
   (`src/organisations/models.py`, `AGENTS.md`). Writers: `service.add_member`
   (control plane `admin_members.add`, which Ticketing onboarding also uses;
   Bookings sign-up; Events organiser creation) and invitation acceptance in
   `members.py`. (high)
3. `org.membership_grant` adds product role bundles to a membership, with
   expiry, revocation, grantor and cascade (ADR-0044). (high)
4. HR's add-staff path (`src/baseline/add_staff.py`) writes the account,
   `hr.employment_record` and `auth.user_role_assignment` rows. It writes no
   `org.membership`; no HR or baseline module calls `add_member`. GAA and GMS
   staff are therefore employees without a membership unless someone added
   one by hand. (high for the code; the production count is unknown)
5. `hr.employment_record` (`src/staff/models.py`) has `user_id` **unique**
   across all organisations, an `organisation_id` foreign key to
   `hr.organisation` (not `org.organisation`; ADR-0022 bridge A shares the
   keyspace), department, grade, dates and status. `live_employment_clause`
   defines "live". (high)
6. `auth.user_role_assignment` holds role, scope `SELF|DEPARTMENT|ALL`,
   department, `effective_from/to` and delegation provenance per user and HR
   organisation. `policy.assignment_in_effect_clause` gates it on live
   employment in the same organisation; with no employment record at all the
   assignment stays live. (high)
7. Plain `auth.user_role` links carry global roles with no organisation:
   console roles, app Join roles (`<app>-member`), Events staff roles
   (ADR-0050) and some GAA product roles. (high)
8. `org.contact` (`src/contacts/models.py`) is unique per organisation and
   email hash; `user_id` is an optional, foreign-key-free link to an account,
   kept as `former_user_id` after erasure. Bookings customers, Events cash
   orders and Salesbus route stops link by `contact_id`. (high)
9. Product tables that name people in an organisation:
   `events.organiser_members` (legacy copy of membership, still read in
   `events/service/organiser_admin.py`; #3807 retires it);
   `janitorial.staff` (`user_id` unique, `contractor_id`, role text; the
   contractor has an optional `organisation_id`, and no membership is
   written); `bookings.provider` (optional `user_id` on a bookable resource);
   `salesbus_run.driver_user_id`. (high)
10. Account deletion anonymises the account, ends organisation access
    (`auth.service._end_organisation_access`), keeps employment rows and
    unlinks contacts (`src/hr/AGENTS.md`, ADR-0058). (high)

**Interpretation:**

- The membership already has everything a person–organisation link needs
  (lifecycle, uniqueness, audit, grants). The gap is that the employment and
  the HR role stores do not hang off it. (heuristic, high)
- Employment and contact are different facts from membership: one says "works
  here, in this department and grade", the other "this organisation knows this
  person". Merging either into membership would put HR detail or personal
  data into the access table. (best practice, high)
- Creating memberships for existing staff can widen access, because routes
  gated only by membership on an entitled app admit any member. They are
  reached through alias dependencies (`OrgMember`, `EventsOrgMember`,
  `BookingsOrgMember`, `RewardsOrgMember`, `GuidanceOrgMember`,
  `ContactsOrgMember`) and through `require_org_app`, whose `minimum` defaults
  to `MEMBER`; a review counted about 48 such lines on `dev`, not yet resolved
  route by route. (medium)
- The same widening applies to leavers: a membership that stays `active`
  after employment ends keeps passing every any-member route. (high)

**Uncertainty:**

- How many production staff already have a membership, and how many
  assignments have no employment record. The read-only report in step 1
  answers this with counts and ids only.
- Whether any organisation needs one person employed twice (two
  organisations, or two contracts in one). Not today; fact 5's unique index
  forbids it, and #3855 is latent because of it.

## Options considered

1. **Membership is the one link; employment and contact attach to it
   (chosen).** Small: the tables exist. Each concept keeps one owner module.
   Access reads one store once ADR-0080 S4 lands. Cost: a membership for every
   employee, and an audit of member-only routes before it exists.
2. **Employment is the link for staff organisations, membership for the
   rest.** No new rows, but every check asks "is this an HR organisation?",
   two stores live on and Add staff stays split. Rejected: it is the status
   quo that #3252 exists to end.
3. **One `person` table owning all four.** One place to look, but it mixes
   personal data, HR detail and access in one table owned by no module,
   needs a rewrite of every foreign key and is not additive. Rejected.

## Decision

### 1. Four concepts, one owner each

| Concept | Table | Owner module | What it says |
| --- | --- | --- | --- |
| Account | `auth.user` | `auth` | Who signs in. One per person; with work accounts (#2925) an account belongs to a person or to an organisation. |
| Membership | `org.membership` (+ `org.membership_grant`) | `organisations` | This account acts for this organisation, with these roles at these scopes. The only source of organisation access. |
| Employment | `hr.employment_record` (model in `src/staff`) | `staff` | Optional HR detail of a membership: department, grade, dates, status. Only for organisations that use HR. |
| Contact | `org.contact` | `contacts` | A person this organisation knows, with or without an account. Never grants access. |

### 2. Mapping of today's tables

| Today | Becomes | Step |
| --- | --- | --- |
| `auth.user` | Account, unchanged | — |
| `org.membership`, `org.membership_grant` | Membership, unchanged; grants gain scope (#3252 design) | 4 |
| `hr.employment_record` | Employment of the membership with the same organisation and user | 2, 3 |
| `auth.user_role_assignment` | Scoped membership grants (`ALL` → organisation, `DEPARTMENT` → unit, `SELF` → own), per the #3252 design | 4 |
| Plain `auth.user_role` holding console, app Join or Events staff roles | Stay account-level (platform roles); console roles move to a Barrels organisation in ADR-0080 S7 | — |
| Plain `auth.user_role` holding GAA product roles | Organisation-scope grants in the employer's membership (#3252 design) | 4 |
| `events.organiser_members` | Membership (#3807) | 5 |
| `janitorial.staff` | Product detail (badge, crew role) of a membership in the contractor's organisation | 6 |
| `bookings.provider.user_id`, `salesbus_run.driver_user_id` | Product references to an account; unchanged | — |
| `org.contact` | Contact, unchanged | — |

### 3. Invariants

1. **One membership per organisation and account** (today's unique index).
   Removal sets `removed`; nothing deletes a membership row.
2. **Membership is the only source of organisation access.** Organisation
   keys come from the membership role and its live grants (ADR-0044,
   ADR-0080). Employment, contact, job title and grade grant nothing
   (ADR-0055).
3. **Employment needs a membership.** Every employment record has a
   membership with the same organisation and account. Employment is never the
   only link between a person and an organisation.
4. **Employment gates, it does not grant.** While a membership has an
   employment record, its grants are live only while that employment is live
   (today's `assignment_in_effect_clause`, moved behind the `staff` hook of
   ADR-0080 S3). The SELF-scope baseline staff role and `account-member`
   survive ended employment as today (#2361).
5. **A leaver's membership becomes `former`.** Ending employment revokes
   every live grant of that membership (sets `revoked_at`, audited with the
   ending as the trigger, as it ends assignments today); the grants are not
   merely gated, so nothing comes back if employment becomes live again. It
   also moves the membership to a new status `former` (an additive `MembershipStatus` value). A `former`
   membership passes no any-member route and holds no organisation key; it
   admits only self-service reads of the person's own records (payslips,
   leave history, documents). Removing the membership (`removed`) stays a
   separate, audited act.
6. **At most one live employment per membership.** Today's stricter rule (one
   employment record per account, fact 5) stays until a need for more is
   shown; relaxing it to one per organisation and account is a later, separate
   change that must fix the user-only joins first (#3855).
7. **A contact never implies a membership, and a membership never needs a
   contact.** When both exist for the same organisation and account, they are
   linked by `contact.user_id` and stay two records. Personal data lives in the
   contact or the account, never in membership, grant or employment rows
   (ADR-0028, ADR-0037).
8. **Product people tables are detail, not access.** A product row naming an
   account inside an organisation (`janitorial.staff`, a future roster crew
   row) belongs to a membership in that organisation; access in the product
   comes from that membership's grants, never from the product row.
9. **One organisation key.** Everything refers to `org.organisation.id`.
   Employment keeps its `hr.organisation` foreign key until ADR-0022 phase 2;
   the shared keyspace makes the two ids equal.
10. **Deletion.** Account deletion ends memberships and grants, keeps
    employment rows on the anonymised account and unlinks contacts (fact 10).
    No step below changes that.
11. **Re-hire never revives a removed membership.** When employment starts
    for an account whose membership is `removed`, `ensure_membership` leaves
    it `removed`, writes nothing else and flags it for an audited human
    decision (re-invite or keep out). A `former` membership returns to
    `active` with the new live employment; its old grants stay revoked
    (invariant 5), so it holds no keys until someone grants them anew.

### 4. Migration path (each step one pull request, additive until step 8)

| # | Step | Kind | Gate |
| --- | --- | --- | --- |
| 1 | **First safe slice.** A read-only people report in `organisations` (admin route `GET /api/v1/organisations/admin/people-report`, key `organisations.people_report.read`, counts and ids only): employment records with no matching membership, role assignments whose organisation and account have no membership, assignments with no employment record, leavers (accounts whose employment in an organisation has ended, counted by their membership status there: none, `active`, `removed`), and a static list of organisation routes admitted by membership alone. The route list resolves dependencies, not text: it follows the alias dependencies (`OrgMember`, `EventsOrgMember`, `BookingsOrgMember`, `RewardsOrgMember`, `GuidanceOrgMember`, `ContactsOrgMember`) to their resolver and treats `require_org_app` without `minimum` as `MEMBER`; a route counts when it needs no key. Tests on seeded fixtures. No migration, route or `openapi.json` change. | read-only code | agent; security review |
| 2 | Employment implies membership: HR add staff and employment create call `organisations.ensure_membership(member)` in the same transaction (the bridge A pattern), behind a flag; a data migration backfills `member` memberships for live employment, with `source`-tagged audit rows. Only after step 1 shows no member-only route would widen access for GAA or GMS. | additive write + data | owner (permission data) |
| 3 | Employment gate behind the `staff` hook (ADR-0080 S3): membership grants of an employee are live only with live employment. Adds the `former` membership status (invariant 5): ending employment revokes the membership's live grants (`revoked_at`, audited) and moves the membership to `former`, every any-member dependency refuses it, and only own-record self-service routes admit it; leavers who still hold an `active` membership move to `former` in the same pull request; `ensure_membership` follows invariant 11 for re-hires. | code + additive status value and data | agent; security review; owner (the leaver data move) |
| 4 | Role assignments and GAA plain links become scoped membership grants: the #3252 design PRs 2 to 8 (expand, shadow read, read flip after three clean days, writers write grants). | additive, then switch | as in that design |
| 5 | `events.organiser_members` folds into membership (#3807). Independent of steps 2 to 4. | additive, then switch | agent |
| 6 | Janitorial staff get a membership in their contractor's organisation; the crew screens read it. After ADR-0080 S4 for Janitorial. | additive | owner (permission data) |
| 7 | One-step Add staff (#3238) creates account, membership, grants and employment in one transaction; the admin console People page shows account, memberships, employment and roles together (#3252 slice 4). | code, UI | agent |
| 8 | Contract: stop reading, then drop `auth.user_role_assignment` and `events.organiser_members` after one clean release. | deletion | owner |

Steps 2, 3 (the leaver data move), 6 and 8 change who can do what or delete data, so the owner approves
each as it is built; nothing in this record decides them.

## Consequences

- **Easier:** one answer to "who is in this organisation and what may they
  do"; Add staff and HR Setup become one step; a People page reads one join;
  access reviews (ADR-0080 S7) cover one store.
- **Harder:** HR flows write a membership as well as employment; every new
  member-only route must be checked against organisations with employees.
- **Forbidden:** new tables linking a person to an organisation for access
  outside `org.membership`; access derived from employment, contact, grade or
  a product people row; personal data in membership, grant or employment
  rows; a contact created or removed as a side effect of membership.
- **Risks:** step 2 can widen access (step 1 measures it first); leavers keep any-member access until step 3 moves them to `former` (step 1 counts them); drift between
  employment and membership during steps 2 and 3 (the report doubles as the
  reconciliation check); lockout during step 4 (the #3252 shadow-read design
  covers it).
