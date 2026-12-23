# stores domain — agent context

**Owner:** GAA internal stores requisition (Stores module of the gaa-admin portal, routes still under `/salesbus`). Delivered by Barrels; GAA is the acceptance authority. Not a Barrels product.

- Tables live in the `stores` schema of the **main** database (main Alembic history, revision `stores20261017`). Not a separate-database domain.
- Layout: `models.py`, `schemas.py`, `access.py` (caller context + scoped authority), `stock.py` (the only code that changes a stock level), `service.py` (catalogue, locations, stock, requisitions), `router.py` (`/api/v1/stores/*`), `audit.py` (change-history registration, called from `src/database.py`).
- **Tenancy is reused, not invented.** The caller's organisation and department come from their HR `EmploymentRecord`; no employment record means 403. Approval and management authority come from role assignments via `src.auth.organisation_scope.permitted_departments`. A client never supplies an organisation or department: a requisition is always filed under the requester's own department.
- **Permissions** (declared in `src/stores/register.py`; roles in `src/auth/permissions.py`): `stores.view` (catalogue, stock, own and in-scope requisitions), `stores.request`, `stores.approve` (per department), `stores.manage`. Seeded roles: `stores-requester`, `stores-approver`, `stores-keeper`. Existing roles (`staff`, `hr-supervisor`, …) are **not** changed; grant a stores role with a department (or organisation) scope in the admin UI.
- **Catalogue, locations and stock are organisation-wide**, so changing them needs a `stores.manage` grant that covers every department of the organisation. Delivering a requisition needs `stores.manage` for the requisition's department.

## Invariants

- Requisition states: `DRAFT → SUBMITTED → APPROVED | REJECTED`, `APPROVED → PARTIALLY_DELIVERED → DELIVERED`; `CANCELLED` from draft or submitted (requester only). Drafts are visible only to the requester.
- The requester can never approve or reject their own requisition, whatever they hold. Approval may lower line quantities, never raise them; at least one line must stay above zero.
- Delivery locks the requisition and the stock rows (stable item order), writes `ISSUE` movements and updates line `delivered_quantity` in **one transaction**. A shortfall (409) or an over-delivery (422) changes nothing.
- Stock is never negative: `stock_level.quantity >= 0` is a DB check as well as a service check. Every change goes through `stock.apply_movement` and leaves a `stock_movement` ledger row (receipt, issue, adjustment). An adjustment sets the **counted** level, needs a reason and is audited like every tracked model.
- Items, locations and requisition lines are never deleted — deactivate. SKU is unique per organisation (case-insensitive check).
- A requisition outside the caller's reach answers 404, not 403.

## Notifications

`notifications.py` registers five events with `src.notifications.events` (registered in `src/database.py`) and calls `notify()` inside the requisition's own transaction, so a rolled-back change never notifies. Submitted (direct create with `submit` or draft submit) → holders of `stores-approver` whose grant covers the department (`default_roles`, tunable in notification settings; "waiting for approval" cannot be muted by email opt-out). Approved / rejected → requester. Partially delivered / delivered → requester. The actor is excluded; texts hold only reference, requester and department (never approver notes). `dedupe_key` is `<event>:<requisition>`; delivery events add the running delivered total, so a retried delivery is silent and each real delivery is announced once. A user's per-event email opt-out and any snooze are honoured by `notify()`. Approvers who hold `stores.approve` through another role (not `stores-approver`) are not told unless the role is added to the event in notification settings.

## Granting the stores roles (admin note)

Roles are seeded (`stores-requester`, `stores-approver`, `stores-keeper`) and not changed on existing roles. A superuser grants them in gaa-admin: **Users** → open the person → **Manage user** → role assignments → pick the role, a scope and, for `DEPARTMENT`, the department. Everyone must also have an active HR employment record (it fixes their organisation and department).

- `stores-requester`: scope `SELF` is enough; requisitions always file under the employment department.
- `stores-approver`: scope `DEPARTMENT` + the department they approve (or `ALL` for every department of the organisation). They cannot approve their own requisitions.
- `stores-keeper`: scope `ALL` to maintain the catalogue, locations and stock (organisation-wide manage); a `DEPARTMENT` keeper can deliver only that department's requisitions.

With no UI: `POST /api/v1/auth/role-assignments` (superuser) with `{"user_id": "<uuid>", "role_id": "<uuid of the stores role>", "scope": "DEPARTMENT", "department_id": "<department id>", "organisation_id": "<org id>"}`; list roles with `GET /api/v1/auth/roles` to find the `role_id`.

## Budget requests (#1894, `budget.py`)

A department asks to spend from its budget on one item: `stores.budget_request` (+ `budget_request_decision`, `budget_deputy`). Approval runs in three steps in a fixed order (department manager, director, general manager), then the accounts office receives it. The steps are a table in `transitions.py` (`BUDGET_STEPS`, `BUDGET_TRANSITIONS`) and not the HR workflow engine, because `stores` and `hr` are both product modules and ADR-0077 forbids one importing the other; `stores` imports only platform modules (`auth`, `staff`, `audit`, `notifications`).

- **Keys** (one action each): `stores.budget_request.read | write | submit | approve_manager | approve_director | approve_general | receive`, and `stores.budget_deputy.manage` (`submit` is its own key because `tests/test_permission_key_single_action.py` counts submit as a different kind of action from write; the requester role holds both). Seeded roles (new, no existing role changes): `stores-budget-requester`, `-manager`, `-director`, `-general-manager`, `-accounts`, `-deputy`, `-deputy-admin`. Manager and director steps (and read and write) are bounded by the grant's department; the general manager step, receive and the deputy key need an organisation-wide (ALL) grant.
- **Organisation and department** come from the asker's employment record, never from the client. A draft is seen only by the asker; a request outside the caller's reach is 404. `waiting_for_me=true` is part of the SQL query (before paging) and must agree with the `can_decide` flag of the detail.
- **Rules for every step**: nobody decides about their own request, and nobody decides twice in one round (a database unique constraint as well as a check). The row is locked while deciding; the second of two simultaneous deciders gets 409 and nothing is written twice. Every decision is an inserted row, never changed; a return starts a new `round` (decisions of earlier rounds stay in the detail).
- **When the person who asks holds a step** (decided 23 Dec 2026): that step is signed by nobody and is recorded as a `not_needed` row for the round (worked out once, at submit, with the scope used for deciding). The last step is never left out: the organisation's named deputy (`budget_deputy`, one row per organisation) signs it instead; without a deputy, or when the deputy is the asker, submit answers 409. A deputy must already hold a role with the read key (the seeded `stores-budget-deputy`), or naming them is refused (422), because they could not open the request. A deputy changed later counts for requests still waiting at the last step. The rule lives only in the `BUDGET_STEPS` rows (`when_asker_holds`).
- **Repairs after the outside review**: a decision body names `step` and `round`, compared under the lock (409 when moved on); the deputy reads only requests waiting for them or decided by them (`_readable` and its SQL twin `_visible`); change and submit need the asker's present department to equal the request's (cancel stays possible); submit re-checks the deputy; the change history uses `budget.read_visibility`; amounts, details, reasons and notes are `sensitive` in the audit trail; what a step may pass over is `transitions.budget_targets`, derived from `BUDGET_STEPS`. **Nobody left to sign** (one person holds two steps, or the accounts office is one person who asks): no new mechanism; the 409 and the route descriptions say the organisation gives the role to one more person, and the request goes on.
- **Cancel** until the first yes of the round (the table allows it from every waiting state because skipped steps can leave the request waiting at the director or general manager; the service refuses once a yes exists).
- **Notices** (`notifications.py`): the holders of the next needed step's role are told (`stores-budget-manager`, `-director`, `-general-manager`, `-accounts`); the named deputy alone when the last step is theirs; the asker is told of a rejection, a return, the last yes and the receipt. Number, department and asker only: no amount, no note. Dedupe per request, round and event.
- Open (see the pull request): attachments such as a quotation, a link to purchase orders or stock, an amount below which a step is left out, a budget table to check the budgeted amount against, and who receives when the accounts office is the asker.

## Not built yet

Reservation of stock at approval (approval does not hold stock; availability is only checked at delivery), reorder levels, units of measure beyond a label, and moving stock between locations.

## Tests

`tests/stores/test_notifications.py` — recipients, dedupe, opt-outs, no secrets in text. `tests/stores/test_stores.py` — lifecycle, partial delivery, self-approval, cross-department denial, org-wide manage gate, stock invariants, adjustment audit. Use real JWT fixtures and `db_async`.

## Related

`docs/playbooks/full-stack-feature.md`; ADR-0008 (approval pattern — this domain uses a single-step department approval, not the HR workflow engine); `docs/web/gaa-admin-reference.md` (`/salesbus` routes).
