# Portfolio Planning System

**Status:** Authoritative planning index  
**Effective:** 2026-08-16  
**Owners:** Barrels Grenada and designated GAA/GMS programme authorities

This directory is the entry point for planning work across the Barrels Grenada
repository. It separates company products, client programmes, and repository
delivery while preserving the dependencies among them.

## Authoritative views

| View | Governs | Does not govern |
| --- | --- | --- |
| [Barrels Portfolio Implementation Plan](barrels-portfolio-implementation-plan.md) | Company priorities, products, investment sequence, and portfolio gates | GAA/GMS operational policy or implementation-level task detail |
| [GAA/GMS Client Programme Plan](gaa-gms-client-programme-plan.md) | GAA institutional outcomes, GMS operational services, staff-platform rollout, and acceptance | Barrels product investment outside the client engagement |
| [Repository Delivery Map](repository-delivery-map.md) | Ownership, maturity, lifecycle, and dependencies for every repository surface | Product strategy or institutional approval |

The three views must be read together. None is a replacement for the others.
Specialist specifications, ADRs, runbooks, and catalogues remain authoritative
inside their narrower domains.

## Ecosystem direction

The [31 October product amendment](../strategy/barrels-product-strategy.md#connected-ecosystem-direction--31-october-2026)
records the daily home, account boundaries, community and business direction.
Its [portfolio amendment](barrels-portfolio-implementation-plan.md#ecosystem-planning-amendment--31-october-2026)
keeps discovery separate from scheduled delivery. Use these amendments when
interpreting older assumptions about the corporate homepage and shared accounts.
[ADR-0080](../adr/0080-barrels-access-model.md) (7 Dec 2026) records the
architecture for organisation-owned work accounts.

## Current focus (owner decisions, 23 and 28 December 2026)

- **GAA and GMS work comes first:** the Met Office, then the airport teams, then
  aviation partners, then Barrels products.
- **Product goal:** by the end of June 2027, the Met Office and three airport
  teams do their daily work in the system. The
  [release groups](../scrum.md#releases-ch-18-fixed-sprint-flexible-scope) follow
  from it.
- **Babydoll Beauty Bar relaunches on Barrels Bookings after the GAA and GMS
  work.** The relaunch date is open. Bookings opens to businesses with the relaunch.
- The GAA airport supervisor pilots Janitor in one terminal zone first.
  Contractor office and multi-client work follow the pilot.
  [23 December Janitor decision](https://github.com/barrels-grenada/grenmet/issues/2926#issuecomment-7985867730).
- The bus contractor is in reserve, with no date. Shop Keeper and Salesbus, as live
  clients, come right after the sprint goal.
- The [Scrum plan](../scrum.md#replaces-ch-16-17-one-vision-one-order)
  records the earlier focus decisions and the operating rules.

## AI workflow evidence

The [Barrels AI workflow register](../operations/barrels-ai-workflows.md)
records current company pilots, accountable owners and acceptance evidence.
Use it with the Barrels portfolio plan when reviewing investment in a shared AI
capability.

## Classification rules

- **Barrels product:** a market-facing product whose strategy and commercial
  direction are owned by Barrels Grenada.
- **Barrels platform:** reusable company capabilities that support products and
  client delivery without inheriting a client's identity.
- **Client programme:** work commissioned for an institution and accepted by
  that institution. A client programme is not a Barrels product, but its
  software remains Barrels Grenada IP licensed to the client.
- **Operational system:** software or infrastructure used to deliver a live
  institutional function, including systems with independent release cycles.
- **Research/reference asset:** training, exploration, or source material that
  has not passed an adoption gate into a supported product or operational
  service.

Grenada Airports Authority (GAA) is the client organisation. Grenada
Meteorological Service (GMS) is a department of GAA and the operational
authority for meteorological services. Barrels Grenada is the software company
and delivery partner. GAA and GMS are not Barrels products.

Barrels Grenada owns the software in this repository, including software built
for the GAA/GMS programme, and licenses it to GAA. GAA owns its data, official
products, names and logos, and documents marked `Owner: GAA` or `Owner: GMS`.
See the [IP boundary](../strategy/barrels-ip-boundary.md).

## Decision authority

| Decision | Accountable authority |
| --- | --- |
| Barrels product strategy and investment | Barrels Grenada |
| Software architecture and engineering quality | Barrels Grenada |
| Software ownership and licensing | Barrels Grenada; GAA licence terms by written agreement |
| GAA institutional priorities and department rollout | GAA |
| Meteorological policy, warning thresholds, and official products | GMS/GAA |
| Client operational acceptance | Relevant GAA/GMS owner |
| A joint milestone | Both its Barrels delivery owner and institutional acceptance owner |

Implementation evidence comes from code, tests, and deployed-system checks.
Approval, production use, signatures, contracts, and operational acceptance
must be supported by their own records; they are never inferred from code.

## Planning vocabulary

The portfolio uses dependency horizons rather than unsupported dates:

- **Now:** active work or prerequisites that unblock approved priorities.
- **Next:** work ready after named Now gates pass.
- **Later:** valid work that depends on Next outcomes or additional capacity.
- **Explore:** an option requiring discovery or a separate investment decision.

Events receives the default share of discretionary product capacity. A GMS
safety, compliance, continuity, or live-operational need may pre-empt that
priority. Pre-emption changes sequencing, not ownership.

## Change protocol

1. Add or materially change a product or programme in its governing plan.
2. Add its repository surfaces to the delivery map before or with the code.
3. Link detailed requirements instead of copying them into the portfolio views.
4. Record the owner, acceptance authority, horizon, dependencies, and status
   evidence.
5. Run `pnpm docs:check-portfolio`, `pnpm docs:check-links`, and
   `pnpm test:docs`.


## GAA modular-platform delivery

The [implementation guide](../exec-plans/gaa-modular-monolith-implementation.md) records the September 2026 product decisions, three-PWA sequence, FastAPI boundaries and acceptance gates. The source register (kept privately by the owner) tracks new GAA forms, airport references, conflicts and incomplete reviews. These refine the client programme without replacing company priorities.
