# Where to look

**Status:** Active reference  
**Owner:** Barrels Grenada engineering  
**Last updated:** 2026-12-23

The full lookup table, moved out of the root `AGENTS.md` (#2765); the root keeps
the few rows every task needs. Paths are drift-tested by `pnpm test:docs`.

## Where to Look

| I need to understand… | Read… |
| --- | --- |
| Portfolio, client programmes, repository ownership | `docs/portfolio/` |
| Monorepo structure, auth flow, codebase architecture | `docs/technical-overview.md` |
| Barrels product, AI/data platform, IP strategy | `docs/strategy/`: engineering direction only; business strategy and pricing are being moved out of the repo (owner, 11 Dec 2026) |
| GMS service strategy (not codebase architecture) | `docs/architecture.md` |
| Architecture decisions | `docs/adr/README.md` |
| Building a feature end to end | `docs/playbooks/full-stack-feature.md` |
| What every screen and route must hold to | `docs/PRODUCT.md` |
| Checking a change in the running app before saying it is done | `.claude/skills/verify/SKILL.md` |
| Frontend development and testing | `docs/web/development.md` |
| FastAPI dev workflow and testing | `docs/api/development.md` |
| API contracts and public endpoints | `docs/api/contracts.md` |
| Airport access passes and visitor returns | `docs/api/passes-reference.md` |
| Security posts, patrol rounds, handovers and reports | `docs/api/guarding-reference.md` |
| Airport tenancies, insurance and handovers | `docs/api/tenancies-reference.md` |
| Car parks and how full they are (Barrels Parking) | `docs/api/carpark-reference.md` |
| Key custody, vehicle checks and repairs | `docs/api/fleet-reference.md` |
| Auth package API | `packages/auth/README.md` |
| Environment variables | `docs/env.md` |
| Port allocation | `docs/ports.md` |
| Deployment | `docs/deployment.md` |
| Release promotion | `docs/operations/release-runbook.md` |
| Infrastructure, backups, incidents | `docs/infrastructure.md` |
| Security baseline | `docs/security.md` |
| Anonymous (account-less) write paths | `docs/security/account-required-audit.md` |
| Troubleshooting | `docs/troubleshooting.md` |
| Design system and workflow | `docs/design-system.md` |
| Data architecture and governance | `docs/data-architecture.md` |
| Data protection statement per product (Bookings, Events, HR) | `docs/privacy/README.md` |
| GMS programme / SOPs | `docs/internal/` |
| HR forms and new form modules | `docs/hr/adding-a-form-module.md` |
| HR forms, roster, attendance and timesheet alignment | `docs/hr/end-to-end-alignment.md` |
| Agent workflow, git, blast radius, hooks | `docs/agents/workflow.md` |
| Agent helpers, principles, routines, run records, benchmarks | `docs/agents/README.md` |
| Agent factory: flow metrics, session scoring, self-improvement loop | `docs/agents/factory.md` |
| Weekly factory scorecard (flow, delivery, CI and review numbers, trend) | `docs/agents/factory-scorecard.md` |
| Writing or changing a skill (spec limits, testing, Codex parity) | `docs/agents/skill-standard.md` |
| Agent configuration (how this layout works) | `docs/agent-configuration-guide.md` |
| Vendored ops apps (SURFACE, wis2box) | `VENDORED.md` |
