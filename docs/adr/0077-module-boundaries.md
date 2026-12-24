# ADR-0077: Module boundaries: kernel, platform, products

## Status

Accepted 7 Dec 2026 (owner, on issue #2873: "no backend module should rely on
the next module … the most modular you can make it"). Slice 1 is built: the
layer map `apps/api/fastapi/src/module_layers.py` and the ratchet test
`tests/test_module_boundaries.py`, with the 105 violations of 7 Dec 2026 in
`tests/snapshots/module_boundaries_allowlist.json`. Later slices are listed in
#2873. Amends [ADR-0003](0003-domain-databases.md) (which already forbids
reading another module's tables) and builds on
[ADR-0031](0031-self-registering-api-domains.md). Extended by
[ADR-0078](0078-barrels-platform-architecture.md) (manifests, add-ons, agents
and data).

## Context

The backend follows [FastAPI best practices](https://github.com/zhanymkanov/fastapi-best-practices):
one package per domain with its own router, schemas, models, service,
dependencies, config, constants and exceptions. That guide lets packages import
each other's services ("import them with an explicit module name"), and we did.
The owner wants each backend module to be a building block that any front end
can use: the HR app, the GAA operations dashboard, a staff phone app. Front ends
combine modules; modules don't combine each other.

## Evidence

**Facts (origin/dev `087ff4ac`, 7 Dec 2026, counted with `ast` by the new test):**

- 42 packages under `src/`. 10 self-register through a manifest (ADR-0031).
- 9 kernel files (`src/*.py`, `src/utils`) import a module, for example
  `config.py → auth` and `rate_limit.py → worker`.
- 66 platform files import a product. The largest groups are `baseline → hr` (10),
  `auth → hr` (9), `worker → cap` (8), the GMS sweeps in `notifications`
  (cap, eregister, hr, wxproducts, wxwatch) and the orphan sweep in `storage`
  (bookings, events, incidents, opslog, wxwatch).
- 15 product files import another product: stores → hr (4), and the weather
  group (cap, wxproducts, wxwatch) importing each other (10), plus
  `bookings → cap` and `incidents → wxproducts`.
- 15 pairs of platform modules import each other, 10 of them through `auth`.
- `janitorial` and `transport` already import only `auth`.

**Interpretation:** the fundamentals are not reusable on their own today. A
product cannot be lifted out without its neighbours, and sign-in cannot ship
without HR. (high: these are import facts, not runtime traces)

## Options

1. **Keep the best-practices rule (imports allowed).** No work. Coupling keeps
   growing, and nothing stops a new wrong-way link.
2. **Separate services per module.** Strongest walls, but on one 4 GB server it
   multiplies memory, deploys and cross-service sign-in. Rejected for now.
   Option 3 keeps it possible later.
3. **One app, three layers, enforced by a ratchet test.** Chosen.

## Decision

Every package under `src/` is in exactly one layer, recorded in
`src/module_layers.py`:

1. **Kernel**: shared plumbing in `src/*.py` and `src/utils` (database, orm,
   pagination, rate limits, email transport, outbox, request context, settings).
   It imports no module. The composition roots `main.py`, `domains.py` and
   `database.py` are the only exception: they wire the app.
2. **Platform modules**: the fundamentals any product may use, such as `auth`,
   `organisations`, `audit`, `notifications`, `storage`, `feature_flags`,
   `payments`, `billing`, `worker`, `contacts`, `cases` and `iwxxm` (the IWXXM
   encoders and Schematron checks that eregister and aviationmet both use, #4101;
   it imports no product). They may use the
   kernel and other platform modules, never a product. Two platform modules must
   not import each other: one depends on the other.
3. **Product modules**: one business capability each, such as `hr`, `cap`,
   `wxproducts`, `eregister`, `janitorial`, `transport`, `opslog`, `incidents`,
   `bookings` and `events`. They use the kernel and the platform, never another
   product.

**How modules cooperate without importing each other:**

- **Hooks.** A platform module defines a small registry, for example "staff
  profile provider", "user deleted", "files still in use" or "scheduled job". A
  product registers into it from its `register.py`, and the platform calls
  whatever is registered. This is the pattern ADR-0031 already uses for outbox
  handlers and worker jobs.
- **Outbox events** for anything that can happen after the commit.
- **IDs, not foreign tables.** A product stores another module's ID (as
  `transport` stores a `user_id`) and asks that module's service when it needs
  more. It never joins the other module's tables.
- **Front ends compose.** A screen that needs HR and bus data calls both APIs. The
  backend never builds a combined answer by reaching across modules.

**The goal, as a test (owner, 7 Dec):** "we can delete a module and everything
else should operate properly."

- The goal, not yet today's state: deleting any product module, meaning its
  package, and naming it in `REMOVED_PRODUCTS` (`src/module_layers.py`), leaves the
  app starting and every other module's tests passing.
- A platform module is a foundation. It can be deleted once no product uses it.
- `tests/test_product_removal.py` starts the app and the worker without
  each product in turn, and proves the rule below with production settings.
- Only a product named in `REMOVED_PRODUCTS` is passed over at start-up. A product
  folder that is missing without being named stops the API, the workers and the main
  Alembic history in every environment, so a packaging mistake cannot run with a
  product's routes missing. A name whose folder is still there stops the start too.
  This check covers products only: a missing platform module fails where it is
  imported, which need not be every process.
- No product may be named yet. The deployed start, the data a product leaves in the
  database, its queued messages, its scheduled jobs and the audit of account and
  staff records are not ready for it;
  `test_no_product_is_taken_out_before_its_data_is_settled` lists the open points
  and fails on the first name.
- Running every other module's tests without the product is a later slice of
  #2873. Until then, the import ratchet below is the other guard.

**Enforcement:** `tests/test_module_boundaries.py` reads every file with `ast`,
so nothing is imported, and fails when:

- a package is unclassified;
- a new violation appears;
- an allowlisted violation no longer happens (delete it).

The allowlist may only shrink. Regenerating it (`MODULE_BOUNDARIES_UPDATE=1`) is
for renames only, and the review checks that the diff adds no new kind of link.

**A new module** is added to `module_layers.py` in the same change. Choose
product unless several unrelated products need it and it knows no product.

## Amendment, 18 Dec 2026 (#4101)

`iwxxm` is a platform module. The IWXXM document helpers, the XSD and Schematron
check, the TAF encoder, the schema manifest and the Grenada aerodrome reference moved
out of `eregister/encoders` into `src/iwxxm`, so `aviationmet` can encode an issued
TAF without importing `eregister` (a product-to-product import). The SYNOP-based
METAR/SPECI builder, which needs the register workbook, stays in
`eregister/encoders/iwxxm.py` and imports `src.iwxxm`. No allowlist entry was added.

## Amendment, 19 Dec 2026 (#3002)

`hazard_library` is a platform module. It holds what both the CAP desk and the
impact-based matrix read: the `CapSeverity` and `CapCategory` code lists
(`cap_codes.py`), the hazard profile table and its state (`models.py`, still the
table `cap.hazard_profile`, no migration), the GMS product and colour rules
(`levels.py`), the hazard profile and matrix schemas (`schemas.py`, was
`cap/profile_schemas.py`) and the approved-library lookup (`matrix.py`).
`cap/escalation.py` reads the library through `hazard_library.matrix` instead of
`ibf_suggest`. The CAP-parameter half of `levels.py` stays in `cap`. No allowlist
entry was added.

21 Dec amendment (#3002, IBF slice): `ibf_suggest` and `ibf_router` moved into
`hazard_library`, with no `cap.ibf_suggest` shim. `cap/router.py` still includes
the IBF router (product imports platform), because `openapi.json` lists the two
`/cap/ibf/*` paths between the GMS Pro and CAP alert routes and a manifest slot
cannot sit there. Consequence: leaving `cap` out of `DOMAINS` removes the IBF
routes, unlike the profile routes, which `hazard_library` mounts itself.

21 Dec amendment (#3002, final slice): the transitional exceptions are closed.
`profiles.py`, the profile router and `PROFILE_TRANSITIONS` live in
`hazard_library`, which has a `register.py` that mounts the profile routes before
`cap.cap` and declares `cap.library.manage` and `cap.library.approve` (names
unchanged, so no permission change). The `cap.models` and `cap.levels` shims are
deleted and every importer reads `src.hazard_library` directly. `cap` keeps only
`create_draft` (`profile_draft.py`), which calls `profiles.read_for_draft`. Only
product-to-platform imports remain, so the allowlist did not grow. Left out of
`DOMAINS`, `hazard_library` takes the profile routes and the two library keys with
it and `cap` still starts; the one exception is the IBF routes above, which stay
included from `cap/router.py`.

23 Dec amendment (#2873, weather group): `nhc`, `wxproducts` and `wxwatch` no
longer import each other. `wxwatch` owns the weather archive and registers it
through the kernel `src/weather_archive.py`; `nhc` keeps the NHC collection,
import, reads and the guidance source check, which it registers through
`src/guidance_sources.py`. Still linked through tables, which the import test
does not see: the `nhc` importer writes the shared `archive_*` tables, and
`wxwatch` reads `archive_nhc_*` for its alerts, sweeps and gallery.

## Consequences

- New coupling is blocked from today. Existing coupling is visible and counted.
- Each later slice in #2873 removes one group with a hook and deletes its
  allowlist lines. The order is:
  1. `auth → hr`;
  2. the `notifications` GMS sweeps move into their domains;
  3. the `storage` sweep and the `worker` jobs register through hooks;
  4. the deletion cascades (`auth`, `organisations`);
  5. `baseline ↔ hr`;
  6. `stores → hr`;
  7. the weather group.
- **The weather group** (cap, wxproducts, wxwatch) shares forecast and advisory
  data heavily. If hooks prove artificial there, the fallback is to merge them
  into one `weather` product package with sub-packages. That needs its own
  decision.
- Renaming a package (for example `printix → ticketing`, ADR-0076) regenerates
  the allowlist in the same change. Both names are classified meanwhile.
- `openapi.json` must not change in the refactor slices.
- Harder: a quick cross-module import is no longer the easy path. A hook takes a
  few more lines.
