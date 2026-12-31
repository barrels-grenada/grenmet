# Barrels Grenada Portfolio Implementation Plan

**Status:** Authoritative portfolio plan  
**Effective:** 2026-08-16  
**Horizon:** Five-year strategy expressed through dependency horizons  
**Owner:** Barrels Grenada  
**Last updated:** 2026-12-11

## Purpose

This plan turns the
[Barrels Grenada Product Strategy](../strategy/barrels-product-strategy.md) into
an executable portfolio sequence. It covers company products, client delivery,
shared platform investment, operational obligations, and repository evolution.
It does not replace product specifications, client approvals, ADRs, or
operational runbooks.

The [planning index](README.md) defines the vocabulary and authority model. The
[client programme plan](gaa-gms-client-programme-plan.md) governs GAA/GMS
outcomes, and the [repository delivery map](repository-delivery-map.md) maps
this plan to implementation surfaces.

## Client delivery focus

The 7 October 2026 client focus (staff onboarding and the HR foundation before
Transport and Janitor) is recorded in the
[client plan's current focus](gaa-gms-client-programme-plan.md#current-delivery-focus--7-october-2026).
Barrels product priority follows the owner order in policy 1 below.

Shared organisation identity, account security, scoped roles and audit support
this client need. Employment and app-specific memberships remain distinct;
Events promoters will not need HR employment. Implementing an organisation
selector is not evidence of complete tenancy isolation or permission to roll out
all sectors.

## Ecosystem planning amendment — 31 October 2026

The [product strategy](../strategy/barrels-product-strategy.md#connected-ecosystem-direction--31-october-2026)
records the owner's direction for a personal daily home, independently useful
apps, shared personal identity, separate work accounts, community and business
software. These are planning choices; no delivery reprioritisation or launch
commitment was made. Events and accepted client commitments retain their
current priority.

| Initiative | Horizon and status | Dependencies and acceptance |
| --- | --- | --- |
| Personal daily home | Explore; candidate `dash.barrels.gd`, not implemented | Barrels product owner; settle identity separation, authorised customer activity aggregation, account-page migration and initial journey before scheduling |
| Personal/work identity separation | Decided in [ADR-0080](../adr/0080-barrels-access-model.md) (7 Dec 2026: organisation-owned work accounts and an account switcher); not built beyond that record's Evidence section | Barrels engineering and product owner; inventory existing mixed accounts and memberships, approve architecture and recovery/transition design, prove app and organisation isolation |
| Community app | Explore; eventual X-like direction | Barrels product owner; define moderation, public-profile privacy, operating capacity and first community before investment |
| Ecosystem AI | Explore; first use case undecided | Barrels product owner; choose a real user problem, evaluation, data permissions and cost envelope using the AI strategy |

Daily-home acceptance should demonstrate a customer viewing their own ticket
and client-business appointment without exposing either to another business;
an Events-only customer can still complete their task in Events. Work-account
acceptance must cover an owner with separate personal/work accounts and an
employee with distinct accounts at two businesses. These are future acceptance
scenarios, not claims about current behaviour.

## Portfolio policy

1. Events and Tickets is the first transactional Barrels product and receives
   the default share of discretionary product capacity.
   Owner order of 23 Dec 2026: GAA and GMS work first, then Barrels products.
   It replaces the order of 21 Nov 2026 (Barrels products first).
2. GMS safety, compliance, continuity, and live-operational needs may pre-empt
   Events. The reason and recovery point must be recorded when this happens.
3. Client delivery and Barrels products remain separate even when they reuse
   identity, workflow, UI, data, or deployment capabilities.
4. Shared platform work must be pulled by an approved product or client need;
   speculative platform construction is not a portfolio objective.
5. Dates are commitments only after capacity, dependencies, acceptance owners,
   and external approvals are confirmed. Otherwise work uses Now, Next, Later,
   or Explore.
6. Productization of client software is a separate decision requiring evidence
   of reuse, commercial demand, rights, supportability, and tenant isolation.

## Portfolio register

| Initiative | Classification | Current state | Horizon | Portfolio outcome | Acceptance authority |
| --- | --- | --- | --- | --- | --- |
| Barrels platform transition | Company/platform programme | In progress; transition boundaries 1–8 complete; legacy `GrenMet` infrastructure names remain | Now | Company, product, and client identities are separated without disrupting working services | Barrels |
| Events and Tickets | Barrels product | Live in production at `events.barrels.gd`. E1–E5 built: free and registration tickets, door admission, outlet cash, settlement CSV, cancel and manual refunds; paid tiers (N4b, `events_0010`) run on the PF4 payments core in Stripe test mode or the manual rail only, with checkout UI in `apps/web/events` | Now → Next | Prove discovery → sale → admission → settlement with trusted organisers | Barrels product owner |
| Signal | Barrels media product | Working content-led application with component tests | Later | Maintain a distinct trusted media product and validate its role in the Barrels portfolio | Barrels product owner |
| Barrels corporate hub and control plane | Company surfaces | Company homepage (`apps/web/barrels`) and admin application (`apps/web/admin`) exist; distinct from the proposed personal daily home | Now | Maintain the company entry point and Barrels-only operational control plane; assess further work from current evidence | Barrels |
| GAA/GMS engagement | Client portfolio | Multiple active workstreams at different maturity levels | Now → Later | Deliver accepted institutional outcomes without classifying the client as a product | Joint Barrels and GAA/GMS owners |
| MBIA passenger experience | GAA public-service delivery | Working application; deployment and institutional boundary need reconciliation | Later | Deliver a distinct airport passenger service, separate from GAA staff tooling | GAA/airport owner |
| GAA corporate surface | GAA public-service delivery | Built, not deployed | Later | Provide a GAA institutional site distinct from MBIA and staff administration | GAA |
| Barrels Human Resource | Barrels product | Investment approved 2026-10-18; built from the same Barrels-owned workforce code as the GAA staff platform; HR screens stay in `apps/web/gaa-admin` for now; `apps/web/hr` is in development for the `hr.barrels.gd` host (deployed on Cloudflare Workers, no public address yet) | Next | Offer an organisation-scoped, configuration-driven HR product to other organisations without GAA-specific logic or data | Barrels product owner; launch gated on the [productization prerequisites](gaa-gms-client-programme-plan.md#productization-gate) |
| Streaming/media platform | Barrels product option | Early product brief only | Explore | Validate audience, rights, operating model, and economics before investment | Barrels |
| Pay/Invoice | Barrels product | P1–P3 built (invoices, PDF, manual payments, receivables, reminders); online collection is not yet wired to the PF4 payments core, which is built in test mode ([ADR-0027](../adr/0027-payments-core-and-providers.md), Stripe test mode first) | Next | Prove invoicing, collection, and reconciliation as a product alongside Events; payment rails remain a platform capability that Events also consumes | Barrels product owner |
| Barrels Bookings | Barrels platform capability | Approved 2026-10-19 ([ADR-0024](../adr/0024-bookings-domain.md)); built: studio configuration, public availability and booking, agenda and actions, and deposits on the PF4 payments core (Stripe in test mode; WiPay per business, live checkout approved per business), plus plan billing ([ADR-0065](../adr/0065-barrels-app-subscriptions.md), Stripe test mode until its live switch). The `apps/web/bookings` app (public booking pages and the staff studio) is deployed (see the host table in [deployment](../deployment.md)). Babydoll Beauty Bar is the pilot tenant; its site's Book links and remaining go-live steps are tracked in `apps/web/babydoll/AGENTS.md` and the [cutover checklist](../operations/babydoll-cutover.md) | Later (after the GAA and GMS work) | One organisation-scoped appointments API that any Barrels app or client site uses for services, availability, booking, reminders and deposits | Barrels product owner; pilot accepted by the Babydoll owner |
| Loyalty and rewards | Barrels product | U1–U4 built (ledger, organisation stamp cards, redemption, badges); PF8–PF10 and the PF11 API built (earn sources, Passport, achievements, flag-gated social layer, organisation admin routes); the organisation rewards admin page is in the account app (`apps/web/account/src/app/organisations/[organisationId]/rewards`; the old auth-app path redirects) ([ADR-0030](../adr/0030-rewards-earn-sources-and-gamification.md)) | Now → Next | Decide merchant-funded versus platform-funded rewards and validate with Events and merchant evidence | Barrels product owner |
| Shop Keeper and Salesbus | Barrels product | Accepted 21 Nov 2026 ([ADR-0063](../adr/0063-shopkeeper-salesbus-commerce-core.md)): one Commerce core with two private apps, `shopkeeper.barrels.gd` (built first, Shop Keeper pilot) and `salesbus.barrels.gd`; each business controls its own records; Commerce core (`src/commerce`) and both apps (`apps/pwa/shopkeeper`, `apps/pwa/salesbus`) built; hosting status in the [deployment](../deployment.md) host table | Next (live clients: bugs and safety fixes now, new work after GAA and GMS) | Prove a corner-shop till and a distributor van on one Commerce core with real pilots | Barrels product owner |
| Barrels Health | Barrels product | Accepted 18 Nov 2026 ([ADR-0062](../adr/0062-health-records-foundation.md)): records foundation for private clinics at `health.barrels.gd`; nothing built yet (ADR-0062 status); no real patient data before the ADR-0062 go-live gate | Next | Prove the records foundation with the pilot doctors once the go-live gate is met | Barrels product owner; pilot accepted by the pilot doctors |
| Other transactions (customer-facing shop and similar) | Barrels product options | Reserved identities only (`shop`, port 3008) | Explore | Promote only when evidence and operating capacity justify a product | Barrels |
| Barrels Core AI and data capabilities | Company/platform programme | Direction recorded in [ADR-0014](../adr/0014-barrels-platform-core-direction.md); organisations and tenancy built (ADR-0022); shared platform foundations PF1–PF7 approved 2026-10-20 and built (PF4 payments in test mode only; [foundations plan](../exec-plans/barrels-foundations-plan.md#platform-foundations-pf-series-owner-decision-2026-10-20)); AI capabilities not implemented | Next (organizations, tenancy, audit) → Explore (AI gateway, Knowledge, Automate) | Provide organization-scoped, auditable, vendor-portable AI and data capabilities pulled by approved needs | Barrels |
| Knowledge pilot over GAA/GMS procedures | Client-pulled platform pilot | Idea only; requires client request and data terms | Explore | Prove cited retrieval over institutional documents before any wider Knowledge offer | Joint Barrels and GAA/GMS owners |
| Existing integration gaps | Platform hardening | The three gaps first listed here are closed on dev: Signal subscribe is served by `src/subscriptions`, MBIA contact messages are stored and emailed by `src/contact_forms`, and Resend bounces and complaints are suppressed | Now | Finish the remaining small delivery items listed in [integration opportunities](../strategy/integration-opportunities.md#gaps-to-close-first) | Barrels |
| Integration and API expansion | Company/platform option | Options catalogue only | Explore | Add external providers and internal domain APIs only when an approved product or client need pulls them | Barrels |

## Dependency roadmap

### Now — establish trustworthy boundaries

- Transition boundaries 1–8 are complete (neutral shared contracts, GMS
  package extraction, Barrels brand interfaces, and the GMS/GAA application
  renames). Remaining transition work is the legacy infrastructure identity,
  such as the `grenmet` Docker Compose project and container names.
- Keep current application behavior stable while retiring company-wide uses of
  the legacy `GrenMet` ownership identity. Preserve GMS terminology where it
  names the institution, service, assets, or meteorological capability.
- Treat the GAA staff portal, GMS public site, GMS documentation surface,
  Barrels admin, and Barrels corporate hub as distinct applications.
- Reconcile deployment, documentation, quality reporting, and repository names
  with the transition state after each approved boundary.
- Continue GMS operational work where it closes a safety, compliance,
  continuity, observation, warning, or data-publication gap.
- Advance Events discovery and specification without coupling the prototype to
  GMS-specific presentation or incomplete platform identities.

**Exit gates**

- Neutral shared UI/theme contracts exist and GMS-specific assets live in the
  GMS package. *(Met at transition boundaries 3–5b.)*
- GMS public, GMS documentation, and GAA staff-portal boundaries are explicit
  in code, hosts, navigation, and documentation.
- Events has an approved v1 problem statement, actor model, operational loop,
  payment/payout feasibility decision, and pilot acceptance criteria.
- Active GMS operational priorities have named institutional owners and
  acceptance evidence.

### Next — prove the first complete loops

- Deliver an Events pilot through discovery, organiser setup, publication,
  registration or payment, ticket issuance, offline-capable admission,
  exceptions, and settlement reporting.
- Revalidate the brainstormed Spicemas 2027 target before treating it as a
  release commitment.
- Establish the GMS observation-publication pilot from Sutron collection and
  SURFACE through WIS2 publication, monitoring, archive, recovery, and staff
  acceptance.
- Complete the GMS warning loop from authoring through review, approval, CAP
  publication, dissemination, archive, and post-event verification.
- Harden the GAA staff-platform core and current HR/roster workflows in the GMS
  pilot before onboarding another department.

**Exit gates**

- A trusted organiser completes an Events pilot and reconciliation succeeds.
- GMS signs off defined observation/WIS2 and warning operational exercises.
- The GAA staff pilot demonstrates scoped access, workflow auditability,
  reliable roster/HR behavior, and an agreed support model.
- Shared identity and deployment support distinct product/client branding and
  application-scoped access.

### Later — expand only proven capabilities

- Expand Events according to pilot evidence: directory coverage, ticketing,
  diaspora gifting, organiser operations, support, and analytics.
- Onboard GAA departments one at a time using configuration rather than
  department-specific forks.
- Extend GMS public, aviation, marine, climate, agriculture, hydrometeorology,
  and partner decision-support services after operational approval.
- Develop Signal, MBIA, and GAA public surfaces according to their own product
  or client measures rather than treating them as migration checkboxes.
- Launch Barrels Human Resource to external organisations once the GAA
  programme proves reuse and the productization prerequisites (signed GAA
  licence, tenant isolation, support and pricing) are met.

### Explore — preserve options without implying commitment

- Streaming, unified media subscriptions, advanced offline delivery, and
  creator payouts.
- Further loyalty and commerce work beyond the accepted products (Events,
  Bookings, Shop Keeper and Salesbus, Health), transport, and regional
  expansion. The merchant-funded versus platform-funded rewards decision
  remains open.
- A production weather-data API, delivered by FastAPI (the Hono stub was retired; see ADR-0015).
- Native applications and deeper multi-tenant product infrastructure.
- Research and training assets until an explicit adoption decision gives them
  a supported owner and service level.
- AI gateway, Knowledge and Automate as described in the
  [Barrels AI and Data Platform Strategy](../strategy/barrels-ai-strategy.md).
- External providers and internal domain APIs (Places, Weather Verification,
  Marine Conditions, and others) catalogued in
  [Integration and API Opportunities](../strategy/integration-opportunities.md).

## Capacity and interruption rules

- **Default:** product capacity advances Events after its current dependency
  gates; client capacity advances accepted GAA/GMS work.
- **Safety override:** a meteorological safety, compliance, continuity, or live
  operational incident may interrupt either lane.
- **Client commitment:** a formally accepted GAA milestone competes within the
  client lane unless an executive decision explicitly changes Barrels product
  investment.
- **Platform work:** is scheduled with the initiative that needs it and is not
  counted as an independent product outcome.
- **Recovery:** every interruption records what paused, why, the responsible
  authority, and the condition for resuming the displaced work.

## Measures and review cadence

| Level | Measures |
| --- | --- |
| Portfolio | Initiatives passing gates; active work with named owners; capacity lost to unplanned work; institutional renewals; product continuation/stop decisions |
| Events | Verified organisers, event coverage, purchase completion, admission success, reconciliation accuracy, support/refund resolution |
| GAA client delivery | Accepted workflows, department adoption, manual effort reduced, support load, audit completeness |
| GMS operations | Warning dissemination time, observation latency/completeness, WIS2 publication success, recovery exercises, product verification |
| Platform | Authentication reliability, deployment success, backup restoration, incidents, API/client drift, quality checks |
| Platform AI | AI cost per organization and feature, audit completeness, evaluation pass rate, provider fallback success |

- Review active horizons monthly.
- Review GAA/GMS programme acceptance jointly at least quarterly.
- Review product continuation, deepening, or stopping at each evidence gate.
- Review the five-year strategy annually without converting unvalidated options
  into delivery promises.

## Explicit boundaries

- This plan does not approve payments, production cutovers, infrastructure
  purchases, public warning policy, or changes to operational thresholds.
- Repository software is Barrels Grenada IP; GAA/GMS data, marks, and
  client-owned documents belong to the client (owner decision, 2026-10-03).
  GAA's licence scope, data residency, support, and exit terms remain
  commercial/legal gates until formally agreed. See the
  [IP boundary](../strategy/barrels-ip-boundary.md).
- A repository prototype is not a launched product, and implemented code is
  not proof of institutional acceptance.

