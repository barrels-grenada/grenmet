# ADR-0055: Department grades suggest roles

## Status

Proposed — 2026-11-03 (owner answered four design questions the same day; see below).
Slices 2 to 4 are built behind the `job-roles` release switch, on in local
development and at staging and off in production, with the changes under [Amendment of 27 December
2026](#amendment-of-27-december-2026). Where the two differ, the amendment counts. Partly supersedes ADR-0018 (the sentences quoted below)
and the matching lines in three operations and HR documents. Owner direction of
3 November 2026. The sentences below stay in force until
the owner accepts this record. Amended by
[ADR-0080](0080-barrels-access-model.md): a grade suggests organisation roles
built from templates.

## Context

The owner wants roles and permissions to follow a person's grade in their
department (Manager, Assistant Manager, Senior Technician and so on). Today
every role beyond self-service `staff` is granted by hand, one at a time
(`src/auth/assignments.py` `create_user_role_assignment`, line 52).

These recorded sentences forbid it:

- `docs/adr/0018-modular-access-and-onboarding.md:17` "Job titles alone confer no authority."
- `docs/adr/0018-modular-access-and-onboarding.md:40` "No email domain, subdomain or job title grants access."
- `docs/hr/department-authority.md:7` "Job titles, email domains, websites and app admission never appoint a manager."
- `docs/operations/gaa-governance-launch.md:11` "Job titles and reporting lines never grant permissions."
- `docs/operations/gaa-governance-launch.md:37` "Selecting a senior title does not grant management, HR or CAP access."
- `docs/api/contracts.md:1640` "It does not infer management privileges from a grade."

Owner decisions that still bind this design:

- Ended employment ends all roles. Roles stay ended after reinstatement.
- A department HR administrator only pauses organisation-wide roles.
- Managers and assistant managers have equal authority in their department.
- Only superusers appoint managers or grant platform authority.
- Managers grant only ordinary responsibilities in their scope.
- Self-approval and distinct-approver rules stay owned by each domain.
- Forecasts and alerts need one forecaster. A CAP author may self-approve.
- Two-step sign-in for administrators after enrolment.
- Widening access is an ask-first item, so a person stays in the loop.

## Evidence

- **Fact (high):** a grade is department data: `hr.grade` (`department_id`,
  `code`, `label`, `rank`). `employment_record.grade_id` is nullable. GMS has
  six grades (`src/baseline/gms-grades.json`).
- **Fact (high):** only superusers write `grade_id`
  (`baseline.service.save_staff`, `require_admin` = `is_superuser`). The HR
  employment route cannot change the grade. It can change the free-text
  `position`, which department managers may edit.
- **Fact (high):** one employment record per account
  (`employment_record.user_id` is unique).
- **Fact (high):** weather products already follow the grade directly
  (`src/baseline/product_access.py`). The policy lists grades for each product
  kind; the default is Manager, Assistant Manager and Senior Technician. Only a
  superuser edits it, through `/api/v1/hr/setup/product-access/{kind}`. There is
  no admin screen. ADR-0018 line 13 keeps this rule.
- **Fact (high):** non-superusers may delegate only `staff` for the person's own
  access (`assignments.delegation_authority`, `delegation.py`).
- **Fact (high):** ending employment or a transfer through the HR route ends
  every role except `staff` (#789, #797). Reinstatement restores none.
- **Fact (high):** `baseline.organisation_position` (102 posts) is linked to
  nothing.
- **Fact (medium):** the GMS seed already gives warning (CAP) author, approver
  and publisher to the manager, the assistant manager and seven senior
  technicians (`gaa-governance-launch.md:40`). Today's hand grants already
  follow grade.
- **Best practice:** role-based access with role templates, plus a person who
  approves each grant, is standard for joiner, mover and leaver processes.
- **Heuristic:** a grant derived from data that someone can edit becomes a
  privilege-escalation path through that data.
- **Uncertainty:** the right roles for grades outside GMS; whether HR
  administrators who are not superusers may confirm.

## Options considered

| | A. Automatic grant from grade | B. Suggested, then confirmed | C. Manual, multi-select dialog | D. Drift report only |
| --- | --- | --- | --- | --- |
| Meets owner direction | Fully | Yes | No | Partly |
| Person in the loop | No | Yes | Yes | Yes |
| Escalation risk | Grade edit = grant | Confirmer's own limits apply | Lowest | Lowest |
| Complexity | Low | Medium | Low | Low to medium |
| Demotion | Immediate | Proposed, until confirmed | Manual, easy to forget | Visible |
| Reversibility | Hard (grants spread) | Easy (provenance kept) | Easy | Easy |

A breaks the ask-first rule and turns every grade write into a grant. C leaves
grade and roles drifting apart unseen. D is part of B.

## Decision

Choose B. Suggestions are worked out when they are read, not stored.

1. **Template.** A superuser keeps, for each grade, a list of roles, each with
   a scope. The scope is the person's own access or the grade's own
   department; it is never organisation-wide. Manager and assistant-manager
   roles must use department scope (existing rule).
2. **Suggestions.**
   - *Add:* template roles the person does not hold.
   - *Remove:* roles that came from a template and are not in the current
     grade's template.
   - *Review:* hand grants that are not in the template. These are shown and
     never proposed.

   There are no suggestions for superusers, people with no live employment, or
   people with no grade or an inactive grade.
3. **Nothing changes on save.** Saving a grade never adds or removes a role.
   After HR Setup > Staff saves a grade, the role dialog opens with the
   suggestions already ticked.
4. **Confirmation.** One all-or-nothing request. Each addition goes through
   `create_user_role_assignment` as the confirming person, so every existing
   check applies: employer placement, department match, the delegation ceiling,
   and a verified or administrator-activated email. Each removal sets
   `effective_to`. Both are audited. New rules:
   - The confirming person may not be the subject, even if a superuser.
   - A session verified with two-step sign-in is required.
   - The request carries the grade the screen showed. If the grade has changed
     since, the request is refused (409).
   - The subject's employment row is locked and checked live.
5. **Who confirms.** Whoever may grant that role today. For anything beyond
   `staff`, that is a superuser until the owner decides otherwise.
6. **Products.** Product issue policies keep following the grade directly. A
   "Who may issue" screen shows, for each product, its grades and the people
   those grades let in.
7. **Never read the job-title text.** Only `grade_id`. The free-text `position`
   and the organisation chart's positions never drive access.

### Data model

- `hr.grade_role_template`: `id` uuid; `organisation_id`, `department_id`,
  `grade_id` (foreign key to the grade, which must be in that department);
  `role_id` (foreign key to `role`); `scope` (`SELF` or `DEPARTMENT`);
  `created_by`, `created_at`; `retired_by`, `retired_at`. One live row per
  grade and role (partial unique index). Rows are retired and replaced, never
  edited, so history stays readable.
- `user_role_assignment.grade_template_id` (uuid, nullable, foreign key, never
  deleted): records that a grant came from a template. This is an additive
  migration.
- Audit: template changes and confirmations write through
  `audit.record_change`, giving the grade and the template row.
  `audit_assignment` snapshots include `grade_template_id`.

### Lifecycle

- **Ended employment:** the existing gate ends everything. The suggestion list
  is empty because employment is not live.
- **Reinstatement:** nothing is restored. Suggestions for the current grade
  reappear and need a fresh confirmation.
- **Promotion or demotion:** additions and removals are proposed, never
  applied silently. Pending removals show a warning in the user dialog, HR
  Setup and Access reviews until someone handles them. Product authoring
  follows the new grade at once.
- **Department move:** both the HR route and HR Setup end every role except
  `staff` (HR Setup is fixed here). The new department's template then
  suggests additions.
- **Multiple employments:** not supported today. If added, suggestions come
  per employment record, inside its own organisation and department.
- **Superuser-only grants:** templates may list manager appointments and
  special duties. Only a superuser can confirm them. The template never grants
  the superuser flag, CMS access or organisation-wide scope.

### Security

- Grade writers (superusers only) steer suggestions. If grade editing ever
  opens to others, the confirmer's own limits still apply. Test both.
- Template editors pre-approve bundles: superuser only, in the route, with
  two-step sign-in and an audit record. Same model as editing role definitions.
- A role's permission bundle can change after a template is saved. The
  confirmation audit stores the role's permission keys at that moment.
- Stale access after a demotion is visible, and the owner may choose a
  deadline (open question 2).
- No new permission key is needed in slices 1 to 4. If HR administrators may
  confirm, add a key to `src/auth/permissions.py` and get a separate review.
- Required tests:
  - Saving a grade changes no assignment.
  - Changing the free-text position changes no suggestion.
  - No suggestions for ended, superuser or ungraded accounts.
  - A non-superuser cannot confirm a special role (403).
  - Nobody confirms their own roles (403, superuser included).
  - Confirming without two-step sign-in is refused.
  - A stale grade is refused (409).
  - The batch rolls back entirely when one item fails.
  - An organisation-wide template row is refused.
  - A template for a grade in another department is refused.
  - A non-superuser cannot edit templates.
  - A demotion proposes removals and ends nothing until confirmed.
  - A move through HR Setup ends roles.
  - Reinstatement restores nothing.
  - Product access respects the end date.
  - Audit rows are written for template edits and confirmations.

### Rollout in thin slices

1. **"Who may issue" screen** in HR Setup for product issue policies. It uses
   the existing superuser endpoints and the unused client hooks, with no
   migration. Fix product access to respect the end date. This lets the owner
   set who issues the Marine Forecast and Climate Bulletin now.
2. **Templates:** the table, the superuser editor on each grade, and a
   read-only "Suggested by grade" panel in the user dialog. Also fix the HR
   Setup department move.
3. **Confirm:** the multi-select role dialog (#979) with the batch confirm
   route and provenance. It opens with suggestions ticked after a grade is
   saved.
4. **Removals:** grade-change removals, Access reviews showing differences
   from the template, and a count of pending items.
5. **Only if the owner agrees:** HR administrators who are not superusers may
   confirm.

### Documents to change if accepted

- ADR-0018 lines 17 and 40. Replacement text: "A job title or grade never
  grants access by itself. A grade may suggest roles from an approved
  template; access starts only when an authorised person confirms it. Weather
  products follow the grade directly (product access policy)."
- `docs/hr/department-authority.md:7`, `docs/operations/gaa-governance-launch.md:11`
  and `:37`, `docs/api/contracts.md:1640` (plus a new section),
  `docs/operations/staff-onboarding.md`, `docs/operations/gms-products.md`.
- A pointer at `docs/operations/production-baseline.md:43`, which stays true:
  "Grade edits do not silently change role assignments."
- The ADR index, and the `AGENTS.md` files for auth, baseline and hr. The
  docstring in `src/auth/delegation.py:1` ("never derive from titles") changes
  to "never derive automatically from grades".

## Amendment of 27 December 2026

The owner asked for roles that follow the jobs of the whole organisation, as a ladder:
each level has what the level below has, plus its own.

1. **A job is a grade.** Nothing else is read: not the free-text title, not the chart.
   A job whose last role was unticked still counts as chosen: it proposes to end what it gave.
2. **A job can include other jobs of its department** (`includes_grade_id`). The included
   lists are read each time, so a change at one level carries upwards, as a suggestion
   only. A loop, the job itself and a job of another department are refused. When two
   levels name the same role, the nearest level decides whether it is ticked.
3. **Scope is worked out, not stored.** Since #4255 some roles work only organisation-wide.
   `baseline/role_scope.py` decides the scope, for Add staff too, and the screen says how
   far each role reaches. This replaces "never organisation-wide" in decision 1.
4. **High risk is never ticked.** A role with an elevated, privileged or undeclared key is
   shown under "Decide separately", with what it allows. A list can ask the same for an
   ordinary role (`ask_first`). The one exception is decision 9.
5. **Some roles are never suggested:** the Barrels console, the audit trail, restricted HR
   records, and member roles for anonymous reports or the export of one person's data.
6. **Member roles are named, not given.** Roles of `org.membership_grant` (TAFs, passes,
   incidents) have their own granting rules: some need an owner with two-step sign-in, and
   a grant ends with its granter's access. The list names them and the screen says where
   they are given.
7. **No place limit.** No assignment has a place, so no role can be limited to one airport.
   The screen says so. A field that nothing enforces would be worse than none.
8. **The ladder does not replace a second person.** Rules that compare people (who wrote,
   who approves) stay with each product and are checked on the record.

9. **A narrower job narrows.** When an assignment that came with a job works for the whole
   organisation and the new job gives that role in its department only, the wide one is
   proposed for removal and the narrow one is offered in its place, both ticked, also when
   the role is high risk: the change only takes access away. If the wide one had an
   end date, the narrow one gets the same date, and the screen shows it. One given by hand is only named.
   A narrow one that the person already has does not replace a wide one that lasts longer:
   the job then offers it again until the later date, so confirming never ends access early.
   Nothing ends before a person confirms it (owner answer 2 of 3 November).

### Where a ladder does not fit

`gaa-job-roles.json` leaves these out. They keep a list by duty, or no list:

| Jobs | Why | Proposal |
| --- | --- | --- |
| Nurses | Health details must not pass up to a manager | Own list, included by nobody |
| Duty Manager, customer service, operations assistants | Different work side by side, not levels | One list each by duty |
| Car park attendants | The department is not settled | Own list; it moves with the grade |
| Lauriston (Carriacou) | Many trades at one place, few levels | By duty; the officer in charge gets overview roles. Needs the place limit first |
| Stores and accounts | Who orders, approves, keeps stock and pays must stay apart | Two ladders that do not meet in the manager |
| Tenancies | Who drafts one and who starts it are two people | Two lists beside each other; the department manager only reads |
| Pass cards | Who approves an application and who issues the card are two people | The Security managers do not include the pass control officer |
| Human resources | Private records | By name; no ladder |
| Information systems | Access to systems is a duty, not a level | By name |
| Administrative assistants, drivers, attendants | They support every level | Own list, included by nobody |
| Designated examiner, planner, technical officer | A special duty beside the ladder | Own list |
| General office and directors | Oversight across departments | Read-only overview roles, by name |

### A role for the whole organisation

A role that can be limited to a department is suggested for that department. The
storekeeper is the exception: stock serves every department, and the stock routes need an
organisation-wide grant. A line of `gaa-job-roles.json` can therefore say
`organisation_wide`. It counts only for that role of that job, also
when a job above it in the ladder includes that job (the stores supervisors); no
screen and no request can set it. It holds for that role of that job whether the list was
filled by the button or by hand. Such a role is
never ticked in advance and says "The whole organisation, not only this department".
**Add staff** gives it that way only to a superuser who sends back that it was shown;
otherwise it works in the department, as before. The setup history names it.

### Jobs from the airport structure

A ready-made list can only fill jobs that exist, and only the Met Office had an import.
`GET /hr/setup/job-import` compares each department with `gaa-organisation.json`;
`POST` adds the chosen jobs of one department, all or none, with a setup history row.
It adds only what is missing. It never edits, activates or removes a job, and makes no
department, person or role. A typed job under another code whose code or name is much
alike is shown as a question and starts unticked. The likeness is a heuristic, so the
person decides. Post counts are not in the answer. The Met Office keeps its own import,
because its ids are fixed.

### Not built: supervised recording for cadets

The owner wants cadets to record observations while supervised, once a senior approves
each entry. The register cannot mark an entry as supervised yet. A cadet's list therefore stays empty. Needed first: a key to record only
as a draft, the cadet and the supervisor stored on the entry, acceptance refused for the
one who recorded it, and no sending before that. It is a separate change to the register.

### Not built: other parts

- Giving member roles from this screen, also to many people at once.
- A place on an assignment.
- Pending removals in the Users list and in Access reviews.
- A list for HR administrators to see.

## Consequences

- Easier: onboarding and promotions in one step; drift between grade and roles
  is visible; every grant shows where it came from.
- Harder: two places explain access (templates and product policies); the
  dialog must clearly show what each role allows.
- Forbidden: granting from a grade without confirmation; organisation-wide
  scope in templates; anyone confirming their own roles; reading free-text
  titles for access.

## Owner answers (3 November 2026)

The owner answered questions 1, 2, 5 and 6 below with the proposed defaults:

- **1. Who confirms:** superusers only for now. HR administrators may see
  suggestions but not confirm them. Opening this up later is a separate step
  with its own permission and review.
- **2. Demotion:** extra roles stay until a person confirms the removal, with a
  warning shown. Product issuing follows the new grade straight away.
- **5. Products:** issuing keeps following the grade directly. The "Who may
  issue" screen lets a superuser change which grades may issue each product.
- **6. Grade changer and confirmer:** one person may do both. Nobody can ever
  confirm their own roles.

Questions 3, 4, 7 and 8 are still open. Question 3 has the default "yes".
Slice 1 below needs none of the open answers.

## Open questions for the owner

1. Who may confirm the suggested roles? Today only superusers can grant
   anything beyond basic staff access. Should HR administrators confirm too?
   If yes, ordinary roles only, or manager-level ones as well?
2. When someone is moved to a lower grade, should their extra roles stay until
   a person confirms the removal (the proposed default, with a warning), or
   end at once? Or end automatically after a set number of days?
3. After someone is reinstated, should the screen suggest the roles for their
   grade again? They would still need confirming. The proposed default is yes.
4. Which roles should each GMS grade suggest? Starting point to correct:
   - Manager and Assistant Manager: department manager authority, plus
     warning author, approver and publisher.
   - Senior Technician: warning author, approver and publisher.
   - Mid-level, Entry-level and Cadet: basic staff only.

   Should any grade also get eRegister observer or checking roles?
5. Should product issuing (forecasts, Marine Forecast, Climate Bulletin) keep
   following the grade directly, as now, or also wait for a person to confirm
   each staff member?
6. May the person who changes a grade also confirm the roles, or must a second
   person confirm?
7. Templates for GMS only at first, or for other GAA departments too?
8. Should a specific post on the organisation chart ever matter (for example,
   only the climate post issues the Climate Bulletin), or is the grade enough?
