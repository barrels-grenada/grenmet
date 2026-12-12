# ADR-0078: Barrels platform architecture: modules, add-ons, agents and data

## Status

Accepted 7 Dec 2026 (owner: "build", after reviewing the design on issue
#2873). Builds on:
- [ADR-0077](0077-module-boundaries.md): module boundaries;
- [ADR-0031](0031-self-registering-api-domains.md): manifests;
- [ADR-0025](0025-api-conventions.md): API zones;
- [ADR-0026](0026-platform-reliability-primitives.md): the outbox;
- [ADR-0020](0020-feature-flags-with-success-metrics.md): feature flags;
- [ADR-0065](0065-barrels-app-subscriptions.md): app subscriptions.

Nothing here was built beyond what those records describe when it was accepted.
Since then (checked 11 Dec 2026), step 1 of the build order, the #2873 slices, is
under way on `dev`: permission keys collected from manifests
(`permission_catalogue()` in `src/domains.py`), every router mounted from a
manifest, organisation hooks and per-product account deletion; typed integration
events between modules are built (`src/integration_events.py`, #2886). Steps 2 to
4 are not built. The build order is at the end.

## Context

The owner's goal (7 Dec 2026): Barrels is an AI-native, modular, data-driven
company.
- One backend serves many front ends, and each front end uses one or several
  modules.
- Each module has one clear purpose, and the backend repeats nothing.
- Customers get custom solutions by adding modules ("add-ons to everybody"),
  not by changing code for them.

ADR-0077 fixed how modules depend on each other. This record fixes the rest
of the shape:
- what a module declares;
- how an organisation is given add-ons;
- how AI agents reach the backend;
- how data leaves the modules for reports and AI.

**Outside practice (web research, 7 Dec 2026):**
- **A modular monolith suits a small team.** That means one deployable unit
  with enforced internal walls. It keeps the option to split out a service
  later, when there is a concrete reason such as different scaling, a separate
  team or fault isolation. Shopify runs its core this way.
- **Walls need an automated check in continuous integration (CI), or they
  erode.** Rules alone do not solve hard design problems. Boundaries drawn
  early are often wrong, so when unsure, keeping code together is the safer
  default.
- **Each module owns its data.** Modules that read each other's tables form a
  plain monolith, not a modular one.
- **Multi-tenant products sell add-ons through entitlements.** An entitlement
  record is a central list of what each customer has (plan, add-ons, limits),
  checked on every request. It is kept separate from the feature flags used
  for releases.
- **AI-ready products keep business logic in the backend.** Agents get a thin
  tool layer, such as an MCP (Model Context Protocol) server, made from the
  same API, with the same permissions and audit. They never get a second copy
  of the logic.

## Decision

### 1. One backend, three layers, any number of front ends

- The FastAPI app is the only business backend, as the root `AGENTS.md`
  already requires.
- Its packages are kernel, platform or product modules (ADR-0077).
- A front end (web app, phone app, operations dashboard, AI agent) calls the
  modules it needs and composes the screen itself.

**Don't repeat yourself (DRY) means one owner per concept.**
- Each concept (person, organisation, staff record, file, payment,
  notification) lives in exactly one module.
- Every other module refers to it by ID.
- A second copy of a concept is a defect to remove. The first known case is
  HR's own organisation tree beside `org.organisation`, which slice 2 of #2873
  removes.

### 2. A module declares itself in one manifest

Each module's `register.py` manifest (ADR-0031) becomes the single description
of the module. Today it holds mounts, schemas, models, registrations, worker
modules and jobs.
It grows to also declare:
- its **entitlement key and label**, if organisations can switch it on;
- its **permission keys**, instead of the central list in
  `src/auth/permissions.py` (slice 3 of #2873);
- its **per-organisation settings** and their defaults;
- the **hooks** it registers into and the **outbox topics** it publishes.

Every module self-registers (slice 4). The goal: adding or deleting a module
means adding or deleting one package and one line in `src/domains.py`.

### 3. Add-ons are entitlements per organisation, never per-customer code

- **Entitlements** say which modules an organisation may use. They are stored
  in `org.organisation_app` and checked by `require_org_app`.
  - A module's routes for organisations require its entitlement key.
  - `PRODUCTS` and `BUNDLED_WITH` in `src/organisations/entitlements.py` are
    built from the manifests instead of being edited by hand.
- **Plans** are named sets of entitlements. A paid subscription (ADR-0065)
  grants or removes entitlements. It never gates code paths directly.
- **Limits** (seats, records, messages) are numbers attached to an
  entitlement. The module that owns the resource checks them.
- **Settings** cover how a module behaves for one organisation: names, rules,
  templates and schedules.
- **Feature flags** (ADR-0020) stay for releasing and testing. They are not
  how a customer buys something.
- **Custom work** for one customer is configuration first.
  - A need that configuration cannot meet becomes a new product module, which
    can then be sold as an add-on to anyone.
  - There are no customer-named branches, no `if organisation ==` checks and
    no forks.

### 4. AI agents are one more front end

- All business rules stay in the modules.
- An agent calls the same REST API as a person. It uses a real user's or
  organisation's credentials, the same permission keys and the same audit
  trail.
- The agent tool layer (an MCP server) is generated from `openapi.json` and
  the manifests, and carries no logic.
  - It exposes only operations the manifest marks as safe for agents.
  - Anything that writes, pays or deletes needs explicit consent through the
    same step-up rules as people
    ([ADR-0070](0070-admin-console-roles-and-step-up.md)).
- Clear names, descriptions and examples in the OpenAPI contract (ADR-0025)
  are therefore part of the agent interface, not decoration.

### 5. Data-driven through events, read from copies

- Each module records what happened as outbox events, using one shared
  vocabulary (the analytics vocabulary proposed in pull request #2779).
- Reports, dashboards and AI read an analytics copy built from those events.
  They never query a module's live tables.
- Data ownership follows [ADR-0033](0033-data-ownership.md) as amended:
  - GAA and GMS own their data, and Barrels processes it for them;
  - health practices (ADR-0062) and commerce businesses (ADR-0063) control
    their own records.
- Analysis across customers uses only anonymised or aggregate data.

### 6. Split a service out only for a concrete reason

- The app stays one deployable unit.
- A module moves to its own service only when it has a different scaling
  need, a separate team, or a fault that must not take the rest down.
- Its walls (ADR-0077) and its API make that move mechanical when it comes.

## Options considered

1. **Keep growing the app module by module, without a platform shape.**
   Add-ons, agents and analytics would each get invented per product.
   Rejected.
2. **Microservices now.** Rejected for the reasons in ADR-0077 option 2 and
   the research above.
3. **A modular monolith with manifests, entitlements, a generated agent layer
   and an event-fed analytics copy.** Chosen.

## Consequences

- **Build order.**
  1. The #2873 slices: staff directory, permissions from manifests, all
     modules self-register, hooks, the deletion check.
  2. Entitlements and settings from manifests.
  3. The analytics copy (the proposal in pull request #2779).
  4. The generated agent tool layer.

  Each step gets its own issue. It keeps `openapi.json` unchanged unless the
  step is a contract change.
- **A new product starts as a package** with a manifest, an entitlement key,
  its permission keys and its events. A front end for it is a separate choice.
- **Harder:** cross-module screens make more calls from the front end, and
  hooks take more code than a direct import. That is the price of being able
  to remove or sell any module on its own.
- **Risk: over-splitting.** When two modules always change together, merge
  them, as ADR-0077 already allows for the weather group.
