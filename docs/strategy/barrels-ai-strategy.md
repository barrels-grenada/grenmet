# Barrels AI and Data Platform Strategy

**Status:** Working engineering direction  
**Recorded:** 2026-09-23  
**Owner:** Barrels Grenada  
**Last updated:** 2026-12-11

## Purpose

This document records the engineering direction for the AI and data
capabilities that real product and client needs pull into the Barrels
platform. It complements the [product direction](barrels-product-strategy.md).
The commercial side (offers, markets, training and research units, revenue
mix) is maintained by Barrels Grenada outside this public repository.

The
[Barrels Portfolio Implementation Plan](../portfolio/barrels-portfolio-implementation-plan.md)
remains authoritative for priority and sequencing. The proposed platform
architecture is recorded in
[ADR-0014](../adr/0014-barrels-platform-core-direction.md). Ownership is recorded
in the [IP boundary](barrels-ip-boundary.md).

This document does not authorize implementation, infrastructure purchases,
schema changes, new dependencies, or client commitments.

## Ecosystem AI direction — 31 October 2026

AI is intended to support the connected consumer and business ecosystem in the
[product direction](barrels-product-strategy.md#connected-ecosystem-direction--31-october-2026).
Candidate capabilities include natural-language discovery, a shared assistant,
content creation, business operations, community summaries and controllable
personalisation. The first hosted model integration and its delivery order
remain undecided.
Normal navigation and task completion should remain available without AI.

Select a first feature using user value, reliable source data, measurable
evaluation and operating cost. Build on the existing FastAPI and worker
architecture and introduce shared capabilities only when that approved feature
requires them.

A shared identity does not grant the assistant access to another app,
organisation or work account. Showing a customer their own activity is distinct
from using it for recommendations. Define authorised data use, retention,
evaluation and confirmation of consequential actions in the feature design.
Existing domain services remain authoritative for transactions and rewards.

## Internal AI operations

The [Barrels Scan operations brief pilot](../archive/scan-operations-brief-pilot.md)
tests AI in event operations using operator-verified checklist results and
aggregate counts. A Barrels operator reviews both a deterministic brief and an
AI-assisted draft. The comparison measures time through correction, missed
exceptions and factual errors. Use the same pattern for another internal
workflow only after the pilot shows an improvement in the work.

## Company workflows

Start with a business task and its source facts. Use fixed steps for factual
outputs when possible and evaluate AI on the work that requires judgment or
drafting. Existing domain services own transaction state and permission checks.
A person with the existing operational authority reviews consequential decisions.

The [workflow register](../operations/barrels-ai-workflows.md) tracks the
Barrels Scan operations and Events organiser pilots. It records who reviews each
output and how to compare it with the fixed draft. Use the results to decide
whether to extend the workflow and whether a shared service would solve a
demonstrated need.

## Barrels Core

Barrels builds one platform underneath its products rather than separate
infrastructure per product. It has five capabilities:

| Capability | Provides | Existing foundation |
| --- | --- | --- |
| Identity and organizations | Users, organizations, memberships, workspaces, permissions, tenant context | `packages/auth`, FastAPI `auth`, `organisations` |
| Data | Ingestion, storage, APIs, GIS, quality and metadata | PostgreSQL, S3-compatible storage, `storage`, GMS data pipelines |
| AI | Provider-agnostic gateway: routing, policies, usage and cost metering, evaluation | Not present |
| Knowledge | Document ingestion, retrieval with citations, organization-scoped search | Not present; the first build, the Bishop assistant, is decided in [ADR-0074](../adr/0074-bishop-knowledge-assistant.md) |
| Automate | Workflows with AI steps and human approval | ARQ `worker`, `notifications`, HR approval workflow |

Cross-cutting: audit (`src/audit`), security, observability, and billing.

Agents are a later feature assembled from these capabilities (model, knowledge,
tools, workflow, permissions, audit). They are not a separate architecture.

Capabilities are introduced when an approved product or client need pulls them,
consistent with portfolio policy 4. The expected order is organizations and
tenancy, audit, AI provider abstraction, usage accounting, knowledge ingestion
and retrieval, workflow primitives, connectors, evaluations, and then agents.

## Principles

- **Customers own their data.** Barrels does not acquire or sell national,
  institutional, or personal datasets.
- **Vendor portability.** Applications depend on Barrels AI, not directly on a
  single model provider.
- **Auditable AI.** Important AI executions record organization, user,
  provider, model, prompt version, retrieval sources, tools called, output,
  cost, and human review.
- **Cost accounting.** Usage and cost are attributable per organization,
  feature, workflow, and model.
- **Human accountability.** AI assists high-stakes decisions; it does not
  obscure who made them.
- **Deployment choice.** The architecture should eventually support
  Barrels-hosted, dedicated-cloud, and sovereign or on-premises deployments.
- **Existing stack first.** PostgreSQL with pgvector, Redis/ARQ, and
  S3-compatible storage before any new datastore or distributed service.

## Horizon mapping

| Horizon | Work |
| --- | --- |
| Now | No AI implementation in `apps/api/fastapi/src`; internal pilots run through the workflow register |
| Next | Organizations and tenant context (built, ADR-0022), and platform audit, pulled by Events and GAA multi-department needs |
| Later | AI provider abstraction and usage metering, pulled by a first approved AI feature |
| Explore | Knowledge pilot over GMS/GAA procedures; verticals beyond current clients |

Each move between horizons requires the gates in the portfolio plan.
