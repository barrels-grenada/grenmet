# Repository Delivery Map

**Status:** Authoritative repository coverage map  
**Effective:** 2026-08-16  
**Owner:** Barrels Grenada engineering  
**Last updated:** 2026-12-11

## Purpose

This map assigns every material repository surface a primary owner,
classification, lifecycle, and planning destination. It prevents the historical
GMS-first implementation from making unrelated software appear to be owned by
GMS. The [portfolio plan](barrels-portfolio-implementation-plan.md) governs
priority, and the [client programme plan](gaa-gms-client-programme-plan.md)
governs GAA/GMS outcomes.

"Owner" in this map means the operational or planning owner. It does not
change software ownership: all first-party software here is Barrels Grenada IP,
and vendored code keeps its upstream licence. See the
[IP boundary](../strategy/barrels-ip-boundary.md).

Lifecycle terms are **active**, **prototype**, **planned**, **independent**,
**reference**, **generated**, and **historical**. They do not imply production
acceptance.

## Future ecosystem surfaces — 31 October 2026

The [ecosystem direction](../strategy/barrels-product-strategy.md#connected-ecosystem-direction--31-october-2026)
proposes a personal daily home (candidate `dash.barrels.gd`) and an eventual
X-like community app. Neither is an implemented repository surface. No package,
port or deployment allocation is made here. Barrels owns product acceptance;
the portfolio amendment records discovery dependencies.

Since ADR-0057 (2026-11-13) the account app (`apps/web/account`) holds a
person's profile, security, sessions, rewards, tickets, organisations and My
bookings; the auth app keeps sign-in, and its old rewards and tickets paths
redirect to the account app. Moving those experiences into the daily home is
future work, gated on identity and migration design. Separate personal and
organisation-owned work accounts are decided in
[ADR-0080](../adr/0080-barrels-access-model.md) and must not be presented as
existing enforcement beyond that record's Evidence section. Client sites and standalone apps
retain their own purpose; the Barrels admin control plane remains distinct.

## Applications and APIs

| Repository surface | Primary classification and owner | Lifecycle | Planning destination |
| --- | --- | --- | --- |
| `apps/web/auth` | Barrels platform identity | Active | Product-aware shared sign-in with application-scoped access |
| `apps/web/admin` | Barrels control plane (superuser-only; status, organisations; no GMS or GAA modules) | Built (C1); deployed at `admin.barrels.gd` behind Cloudflare Access (status in the [deployment](../deployment.md) host table) | `admin.barrels.gd` (the GAA portal is at `gms.barrels.gd`); never merges with the client portal |
| `apps/web/cap` | GMS-branded public CAP alert hub (active alerts, map, history, feeds); built and operated by Barrels for GMS | Built and deployed at `cap.barrels.gd` (staging: `cap.staging.barrels.gd`) | Public alert hub first; sign-in CAP authoring moves here from `apps/web/gaa-admin` later |
| `apps/web/gmsdash` | GMS Pro: GMS client service giving organisations raw ECMWF/NOAA model point meteograms (not an official forecast); access by organisation entitlement approved by GMS | Built and deployed at `gmspro.barrels.gd` (staging: `gmspro.staging.barrels.gd`; `gmsdash.*` redirects; sign-in configuration per environment in [deployment](../deployment.md)) | Premium GMS products for external users; more products join later |
| `apps/web/ops` | Operations picture desk: read-only live view of an organisation's active warnings, incidents and ops log for GAA/GMS operations (ADR-0079, #1887) | Built (scaffold #3783); deployed on Cloudflare Workers, no public address yet | Operations centre for GAA and GMS |
| `apps/web/barrels` | Barrels Grenada company holding page | Active | Independent static Cloudflare Pages site at barrels.gd |
| `apps/web/babydoll` | Client website for Babydoll Beauty Bar (lash, brow and skin studio); built by Barrels, client owns its name, logo and content | Live (static) at the client's domain `babydollbeautybar.com`; `babydoll.barrels.gd` redirects there; pilot tenant for Barrels Bookings | Static Next.js export on Cloudflare Pages; takes no bookings itself (where its Book buttons point and the remaining go-live steps: `apps/web/babydoll/AGENTS.md` and the [cutover checklist](../operations/babydoll-cutover.md)) |
| `apps/pwa/printix` | Scanner (formerly Printix Scanner; renamed by [ADR-0076](../adr/0076-barrels-events-scanner-replaces-printix.md), folder and package keep the old name until the code rename): gate scanning for Barrels Events tickets; owned and run by Barrels with Barrels branding | Live at `scan.barrels.gd`; scanner, offline mode, organiser screens and staff onboarding built (ADR-0060 amendment, ADR-0061) | Installable phone app (React built with Vite, files only) on Cloudflare Pages at `scan.barrels.gd` |
| `apps/pwa/shopkeeper` | Barrels Shop Keeper: shop records for small businesses on the Commerce core ([ADR-0063](../adr/0063-shopkeeper-salesbus-commerce-core.md)) | Built; deployed on Cloudflare Pages (status in [deployment](../deployment.md#shop-keeper-and-salesbus-cloudflare-pages)) | `shopkeeper.barrels.gd`, port 3043; Shop Keeper pilot |
| `apps/pwa/salesbus` | Barrels Salesbus: route sales on the same Commerce core (ADR-0063) | Built; deployed on Cloudflare Pages (status in [deployment](../deployment.md#shop-keeper-and-salesbus-cloudflare-pages)) | `salesbus.barrels.gd`, port 3030; the old module leaves the client portal |
| `apps/pwa/janitor` | Barrels Janitor crew app ([ADR-0079](../adr/0079-airport-and-met-ecosystem.md)); first customer is a janitorial contractor that cleans at several client sites | Built (sign-in, Today, Me); live on staging (11 Dec 2026) and production (15 Dec 2026) (status in [deployment](../deployment.md#shop-keeper-and-salesbus-cloudflare-pages)) | `janitor.barrels.gd/<org>`, port 3061 |
| `apps/pwa/carpark` | Barrels Parking phone app on `apps/api/fastapi/src/carpark` | Started (staff record how full each car park is; the MBIA parking page can show it); on staging and production, no organisation has it on production yet | `park.barrels.gd`, port 3039 |
| `apps/pwa/bus` | Barrels Bus: the staff bus phone app for drivers and riders ([ADR-0079](../adr/0079-airport-and-met-ecosystem.md)); GAA staff first | Built (sign-in, a driver's runs, a rider's next bus); on staging since 24 Dec 2026 and on production since 27 Dec 2026 | `bus.barrels.gd`, port 3062; the office side is `/bus` in `apps/web/gaa-admin` |
| `apps/web/commit` | Commit, the Barrels Grenada engineering blog: a post every week (one per release from 1.0.0 until 21 Nov 2026; release notes still ship every release) | Live on Cloudflare Pages at `commit.barrels.gd` | Static Next.js export on Cloudflare Pages (ADR-0036 amendment); posts are MDX in `content/posts/` |
| `apps/web/games` | Barrels Games: small browser games, Barrels Bingo first (#4336); view and play are open, anything saved or scored needs a Barrels account | Live on Cloudflare Pages: production since 27 Dec 2026, staging behind Cloudflare Access. No monitoring probe yet | Static Next.js export for Cloudflare Pages; the shared header links Sign in to `auth.barrels.gd` |
| `apps/web/learn` | Barrels Learn: free short courses. Math Lab (CSEC Mathematics), Caribbean Civic Quest (CSEC Social Studies), IT Lab (CSEC Information Technology) and MYROTE (Grenadian Creole, a client course) | Live since 30 Dec 2026. | Static Next.js export for Cloudflare Pages; progress stays in the browser |
| `apps/web/gaa-admin` | GAA staff portal with GMS and GAA modules | Active; renamed at transition boundary 7 | `apps/web/gaa-admin`; GMS pilot followed by GAA department rollout |
| `apps/web/gms` | GMS public weather service | Active foundation; renamed at transition boundary 6 | `apps/web/gms`; forecasts, observations, warnings, and public products |
| `apps/web/cms` | GMS editorial content service delivered by Barrels | Active development | Dedicated CMS database, shared FastAPI identity, reviewed migrations and publishing |
| `apps/web/docs` | GMS public documentation and preparedness content | Active content application; renamed at transition boundary 8 | `apps/web/docs` on the dedicated GMS documentation host |
| `apps/web/events` | Barrels Events product | Active: live in production at `events.barrels.gd` | Events discovery and ticketing; first of the Barrels products in the owner's order (21 Nov 2026) |
| `apps/web/bookings` | Barrels Bookings: appointment booking for Grenada businesses (ADR-0024) | Live on production (status in the [deployment](../deployment.md) host table) | Public booking pages at `bookings.barrels.gd/{business}` and `/studio` on Barrels sign-in; the booking flow comes from `packages/bookings-web` |
| `apps/web/account` | Barrels account: a person's profile and photo, security, sessions, apps, access, rewards, tickets, organisations, notification preferences, delete my account (ADR-0057) and My bookings (ADR-0058) | Built and deployed (status in the [deployment](../deployment.md) host table) | `account.barrels.gd`; signs in through `auth.barrels.gd` (single sign-on); photo API from the FastAPI profile-images routes |
| `apps/web/hr` | Barrels HR: multi-organisation staff HR app, organisation in the path (`hr.barrels.gd/<orgSlug>`) | In development; deployed on Cloudflare Workers, no public address yet; HR screens still live in `apps/web/gaa-admin` | `hr.barrels.gd`, port 3016 (reserved for hr) |
| `apps/web/elections` | Barrels Elections Grenada product (Grenada election coverage and history) | Prototype; 2026 coverage first | Election coverage and results history from static checked data; a FastAPI domain for results night later |
| `apps/web/signal` | Barrels Signal media product | Active | Editorial reader redesign and discovery preview; dedicated Signal CMS deferred until frontend review |
| `apps/web/gaa` | GAA corporate public site: the Authority, leadership, airports and projects; careers, news and tenders behind settings | Built, not deployed; waits for GAA to name who approves the content | Static Next.js export for Cloudflare Pages; planned at `gaa.barrels.gd`, port 3060 |
| `apps/web/mbia` | GAA/MBIA passenger public service | Active | Keep distinct from GAA corporate and staff applications |
| `apps/api/fastapi` | Barrels-operated shared API serving client and product domains | Active | Preserve domain boundaries; own migrations, catalogue seeds, authorization, and generated contracts |

The current `gaa-admin` module ownership is intentionally mixed during the
transition:

| Module | Operational owner | Destination |
| --- | --- | --- |
| CAP, WxWatch, WxProducts | GMS | Remain GMS capabilities presented within the GAA portal |
| HR, users, shared roster/workflow | GAA | Organisation-wide platform core, piloted in GMS |
| Janitorial | GAA Janitorial | Department module |
| Transport/bus | GAA Transport | Department module |
| Salesbus | Barrels | Extract from the client portal; the Salesbus product is accepted as its own app on the Commerce core (ADR-0063) |

## Shared packages

| Repository surface | Primary classification and owner | Lifecycle | Dependency rule |
| --- | --- | --- | --- |
| `packages/cms-migrations` | Barrels delivery tooling for GMS content | Active | Dependency-only package for the canonical CMS migration config; excludes web UI dependencies |
| `packages/auth` | Barrels platform | Active | May serve products and clients; grants no application access by default |
| `packages/ui` | Barrels platform, brand-neutral primitives | Active; separation complete at boundaries 3-5 | Carries no brand prefix; must not depend on a brand package or select GMS branding by default |
| `packages/theme` | Barrels platform display infrastructure | Active | Brand-neutral; product packages supply mappings |
| `packages/admin-kit` | Barrels platform admin shell and page blocks for every admin dashboard (ADR-0068) | Built; no app migrated yet | Brand-neutral: the GMS staff portal layout, colours from each app; draws only (no API calls, sessions or permission checks) |
| `packages/bookings-web` | Barrels Bookings public booking flow (Barrels platform) | Active | Brand-neutral and framework-light: hosts pass server actions, links and class names in as props; never imports the API client at runtime or reads env |
| `packages/pwa-kit` | Barrels platform base for the phone apps (`apps/pwa/*`) | Active; first user is the Scanner | Brand-neutral: each app sets its `--color-pwa-*` colours or imports the shared Plain palette, and passes in its words; never imports the API client or reads env; static-export friendly (no server code) |
| `packages/gms` | GMS client presentation package | Active; extracted at boundaries 4-5b | Owns the GMS logo, palette and components; may depend on shared UI/theme, never the reverse |
| `packages/api-client` | Barrels platform generated client | Generated | Regenerate from FastAPI OpenAPI; never edit generated output manually |
| `packages/email-templates` | Barrels platform messaging | Active | Product/client branding supplied by caller |
| `packages/tsconfig` | Barrels engineering configuration | Active | Shared compile policy only |
| `packages/mutation-testing` | Barrels engineering configuration | Active | Weekly mutation-test tooling only (#3277); no runtime code |

## FastAPI domains and data responsibility

| Domain | Classification | Primary consumer or owner | Direction |
| --- | --- | --- | --- |
| Auth and permissions | Barrels platform | All authorized applications | Add organisation/application-aware grants through a separately approved migration; organizations, memberships, and workspaces follow [ADR-0014](../adr/0014-barrels-platform-core-direction.md) |
| CAP | GMS operational service | GMS forecasters and public feeds | Complete controlled warning lifecycle and dissemination evidence |
| HR, roster, leave, timesheet, exchanges, status, parking | GAA staff platform | GAA, piloted in GMS | Harden shared core and remove department assumptions |
| Billing | Barrels platform/product capability | Approved transactional products | Keep isolated until an approved product consumes it |
| Storage | Barrels platform | Multiple domains | Preserve domain ownership, access controls, retention, and audit |
| Worker and webhooks | Barrels platform runtime | Async product/client operations | Add consumers only with retry, idempotency, monitoring, and ownership |
| Organisations (`org` schema) | Barrels platform | All Barrels products; Events organisers, control plane and invoicing next | Built per [ADR-0022](../adr/0022-platform-organisations-and-memberships.md): organisations, memberships, app entitlements, HR dual-write and `OrgContext`; invites, Events bridge and control plane follow the [foundations plan](../exec-plans/barrels-foundations-plan.md) |
| AI, Knowledge (planned, not present) | Barrels Core platform | Future Barrels products and approved client needs | Direction only per [ADR-0014](../adr/0014-barrels-platform-core-direction.md); each domain needs its own approval, migration, and contract update |

WxWatch, WxProducts, eRegister, Janitorial, and Transport data remain in
separate domain databases, but FastAPI now owns their schemas, migrations,
seeding, and runtime access. The staff portal is a generated-contract client;
this implementation location does not transfer operational ownership away from
GMS or GAA.

## Operational pipelines, tools, and automation

| Repository surface | Classification and owner | Lifecycle | Planning destination |
| --- | --- | --- | --- |
| `scripts/bishop-weather` | GMS tide research and collection tooling | Research | Validate source coverage and provenance before operational adoption; downloaded datasets remain local |
| `scripts/gms-ingest` | GMS weather product ingestion delivered by Barrels | Active development | Verify collection, decoding, storage, freshness, and recovery before operational acceptance |
| `scripts/gms-roster` | GAA staff roster import tooling, piloted in GMS | Active | Review extracted assignments and month boundaries before publishing a roster |
| `scripts/integrations` | Barrels engineering third-party integration readiness checks (Sentry, PostHog) | Active | Confirm provider credentials and host configuration per environment before relying on integration telemetry |
| `scripts/monitoring` | Barrels engineering availability probes and sanitized monitoring reports | Active | CI/CD-managed environment configuration; verify provider delivery before declaring coverage |
| `scripts/perf` | Barrels engineering HTTP performance measurement | Active | Compare first and repeated requests, reject failed responses, and keep credentials out of saved results |
| `scripts/product` | Barrels engineering starter for whole products (`node scripts/product/new-product.mjs`) | Active | Creates a backend module, its first migration and a phone app, registers them, and takes them out again (`remove-product.mjs`) until the product is in dev |
| `scripts/pwa` | Barrels engineering starter for phone apps (`pnpm new:pwa`) | Active | Creates `apps/pwa/<name>` on `packages/pwa-kit` and registers it; refuses a port already built and app names that would break generated code |
| `scripts/production` | Barrels engineering database provisioning | Active | Apply reviewed migrations and repeatable baseline seeds without overwriting recorded operational data |
| `scripts/sutron-collector` | GMS observation operations delivered by Barrels | Active development | Prove hardware collection, durable spool, SURFACE export, monitoring, and recovery |
| `scripts/gnc-collector` | GMS satellite imagery from the GeoNetCast receiver, delivered by Barrels | Active development | Survey the receiver, deploy the timer, and prove freshness, storage and failure alerting before operational acceptance |
| `tools` | Barrels engineering per-PR review page: key-flow capture, filmstrip and PR comment (`tools/review-page`) | Active | Captures seeded or staging data only; the staging Cloudflare Access service token is read from the environment or the factory config, sent only to staging hosts, and never printed or stored in the output |
| `scripts/scrapy-wxwatch` | GMS forecast-support operations delivered by Barrels | Active | Deploy bounded schedules with freshness, storage, database, and alert ownership |
| `scripts/wis2-setup` | GMS/WIS2 integration artifacts | Active pilot | Complete local soak and separately approved global publication gates |
| `scripts/wxregister` | GMS data migration/extraction utility | Reference utility | Retain until migration need is resolved; promote or retire explicitly |
| `tests` | Barrels engineering cross-app checks against deployed environments (`tests/staging`: browser journeys and WCAG 2.1 AA checks after each staging deploy) | Active | Read-only against staging; never mutates records; credentials come from CI secrets and never appear in output |
| `scripts/docs` | Barrels engineering documentation guardrails | Active | Enforce links, portfolio coverage, and document-system integrity |
| `scripts/metrics` | Barrels engineering flow metrics | Active | Read-only daily scrum flow report from `gh` and `git` |
| `scripts/design-system` | Barrels engineering design-system automation | Active | Separate brand-neutral enforcement from GMS-specific contracts |
| `scripts/ops` | Barrels engineering staging promotion automation and post-deploy staging smoke test | Active | Owner enables the promotion workflow and token; failures stay loud and the dev to staging PR is never merged by the script itself |
| `scripts/ci` | Barrels engineering CI image selection | Active | Select affected images conservatively and retain full verification on promotion PRs |
| `scripts/guardrails` | Barrels engineering change-safety automation | Active | Preserve blast-radius checks across all products and programmes |
| `scripts/agents` | Barrels engineering agent-factory tooling: atomic issue claims, run records and reports, session-log archiving and benchmark checks | Active | Keep claims atomic, records validated and reports reproducible; never store secrets, client data or issue text in a record |
| `scripts/lib` | Barrels engineering shared helpers for repository scripts: the allowed GitHub repository names | Active | Keep the list of allowed repositories explicit; a repository move adds its new name before the old one is removed |
| `scripts/testing` | Barrels engineering browser-test rules | Active | Scan Playwright specs for `waitForTimeout`, `.only`, CSS or XPath locators and missing journey tags, and let the baseline of existing hits only shrink |
| `scripts/verification` | Barrels engineering verification tooling | Implemented; host integration acceptance pending | Share local and CI checks, isolate disposable databases by run and worker, and clean up only the current test project |
| `scripts/api` | Barrels engineering API generation/drift automation | Active | Keep OpenAPI and generated clients synchronized |
| `scripts/audit` | Barrels engineering API/UI reference inventory | Active | Reproduce route-reference candidates for the launch ledger; static references do not establish connected journey coverage |

## Infrastructure and operations

| Repository surface | Classification and owner | Lifecycle | Boundary |
| --- | --- | --- | --- |
| `infra/docker` | Barrels platform infrastructure | Active; legacy naming remains during transition | Shared app/API databases and local/staging/production composition |
| `infra/weather` | GMS weather delivery operated by Barrels | Active development | Separate SURFACE/WIS2 lifecycles, collector schedules, durable storage and recovery; GeoNetCast remains local |
| `infra/postgres` | Barrels database bootstrap and compatibility assets | Active | Keep roles/extensions aligned with application migrations and independently managed stacks |
| `infra/backups` | Barrels backup configuration: the public age recipient that encrypts off-site database backups (#2356) | Active | Public key only; the private key is held offline by the owner. Rotation and restore: [restore runbook](../operations/restore-drill.md#encrypted-backups) |
| `infra/cloudflare` | Barrels edge configuration: vendored Cloudflare edge address ranges | Active; used only when `CLOUDFLARE_PROXY_ENABLED` is on | Refresh with `scripts/production/cloudflare_ranges.py --check` / `--update` (quarterly); trusted by Traefik and the origin firewall ([runbook](../operations/cloudflare-proxy.md)) |
| `infra/github` | Barrels repository governance: committed snapshot of GitHub branch rulesets | Active | Regenerate with `scripts/guardrails/github-rulesets.mjs --snapshot` after a ruleset change; `rulesets-drift.yml` fails when GitHub differs from it |
| `infra/workers` | The Barrels Cloudflare Worker `promote-trigger` dispatches `promote-staging.yml` at :17 and `staging-promotion-check.yml` at :48 | Active. The owner deploys with `wrangler deploy`, after the steps in the linked guide | `GITHUB_DISPATCH_TOKEN` keeps Actions read and write only. The check uses its job token for issues. See [staging promotion automation](../operations/staging-promotion-automation.md) |
| `.github/workflows` | Barrels engineering delivery automation | Active | CI, images, deployment orchestration, backups, and database preparation |
| `.github/security` | Barrels engineering security policy | Active | Versioned, reviewed vulnerability exceptions with bounded expiry |
| `.github/actions` | Reusable Barrels CI actions | Active | Centralize supported setup behavior without hiding workflow permissions |
| `.github/dependabot.yml` and `.github/labeler.yml` | Repository maintenance automation | Active | Dependency and change classification only; no product authority |
| `.github/CODEOWNERS` | Barrels engineering review routing | Active | Requests owner review on security-sensitive paths; enforcement is a ruleset setting |
| `.gitleaks.toml` | Barrels engineering secret-scan policy | Active | Default gitleaks rules plus reviewed placeholder allowlists for the secret-scan workflow |
| `.github/ISSUE_TEMPLATE` | Barrels engineering issue intake | Active | Agent-task template: deliverable, constraints, non-goals and acceptance check |
| `docs/operations` | Mixed Barrels engineering and GMS operational controls | Active | Each runbook identifies its operational owner and environment |
| `docs/products` | Product specifications and implementation plans, classified by their named owner | Planned/reference | Keep product scope and acceptance criteria aligned with the portfolio and client programme plans |
| `docs/api` and `docs/web` | Barrels engineering references | Active | Describe current interfaces and delivery practice, not programme priority |
| `docs/adr` | Durable architecture decisions | Active/historical by ADR status | Amend decisions explicitly; never let a roadmap silently override an accepted ADR |
| `docs/internal` | GMS programme, catalogue, evidence, and reporting documents | Mixed draft/active/historical | Subordinate to the client programme view; retain specialist authority |
| `docs/strategy` | Barrels product direction for engineering, AI engineering direction, IP boundary and integration opportunities | Active | Governs product direction for engineering, not client operational acceptance; business strategy is kept outside the repository |
| `docs/archive` | Finished or superseded documents kept for history | Archived | Not maintained; describes the repository as it was on each document's date (`docs/archive/README.md`) |
| `docs/exec-plans` | Repository transition/migration execution | Active plus superseded material | Governs approved implementation boundaries and records historical sequencing |
| `docs/playbooks` | Engineering and agent playbooks | Active | End-to-end implementation recipes linked from `AGENTS.md`; follow the governing AGENTS.md rules |
| `docs/portfolio` | Authoritative portfolio planning system | Active | Reconcile company priorities, client outcomes, and repository coverage |
| `docs/agents` | Agent-facing engineering guidance | Active reference | Keep consistent with root guardrails and executable checks |
| `docs/hr` | GAA staff-platform design evidence | Active/reference | Subordinate to the GAA client programme and productization gate |
| `docs/grenada-ict-law.md` | Grenadian ICT legislation | Active | Identify applicable laws, confirm commencement and record feature acceptance checks |
| `docs/architecture.md`, `docs/data-architecture.md`, `docs/privacy-policy-gap.md`, and `docs/technical-overview.md` | Architecture system of record | Active | Describe current boundaries and approved direction |
| `docs/deployment.md` and `docs/infrastructure.md` | Delivery and cutover references | Active | Require environment owner and release authorization |
| `docs/design`, `docs/design-system.md`, `docs/design-workflow.md`, `docs/email-design.md`, `docs/env.md`, and `docs/env-reference.md` (generated environment variable reference) | Cross-cutting engineering references | Active | Preserve brand and configuration boundaries |
| `docs/PRODUCT.md` | Product principles for every screen and route | Active reference | Record a gap as work to close; the owner approves a changed principle |
| `docs/quality-score.md` and `docs/security.md` | Audit and quality evidence | Snapshot/active by document | Refresh claims explicitly; never treat a score as acceptance |
| `docs/security` | Security audits that back `docs/security.md` (account-required audit, #4067) | Active | Re-run the audit when an anonymous write route is added or removed |
| `docs/legal` | Third-party licence notices and the proposed licence gate | Draft | Owner and lawyer review (#934) before public use |
| `docs/privacy` | Data protection statement per product (Bookings, Events, HR), built from the data inventory | Draft | Owner approval of each statement (#1318); keep in step with `docs/data-architecture.md` |
| `docs/testing.md` | Barrels engineering repository testing strategy | Active reference | Assign verification by runtime and delivery stage; distinguish passing checks from operational acceptance |
| `docs/releases` | Release notes, one file per release, published as the GitHub release text | Active | Written before the release cut so the citation and review checks see them (owner decision on #2025); the published text omits the metadata header |
| `docs/scrum.md` | Barrels engineering way of working (Scrum roles, one-week sprint rhythm, daily release train, Definition of Done) | Active | Owner confirms goal and process changes; production release decisions stay with the owner |
| `docs/grenada-streaming-events-brief.md`, `docs/ports.md`, and `docs/troubleshooting.md` | Product option and engineering references | Mixed Explore/active reference | Follow the authority and lifecycle stated in each document |

The workflow files under `.github/workflows` are one delivery
surface. Their individual image, CI, deployment, backup, database, labeling,
and smoke responsibilities remain documented in workflow and deployment
references rather than duplicated here.

## Repository governance and developer tooling

| Repository surface | Classification and owner | Lifecycle | Boundary |
| --- | --- | --- | --- |
| `AGENTS.md` and `CONTRIBUTING.md` | Repository governance | Active | Commands, safety rules, conventions, and review gates |
| `README.md` | Repository entry point | Active | Orientation only; links to authoritative specialist documents |
| `SECURITY.md` | Vulnerability reporting policy | Active | How researchers report privately through GitHub private vulnerability reporting, and which versions receive fixes; linked from the security baseline |
| `VENDORED.md` | Third-party provenance policy | Active | Defines upgrade and local-change boundaries for vendored stacks |
| `.agents/skills` and `.claude/skills` | Agent workflow playbooks | Active tooling | Support engineering work; they do not set portfolio priority |
| `.claude/agents` | Claude Code role agents (planner, architect, engineers, QA, reviewers) | Active tooling | Delegate engineering work by role; they do not set portfolio priority |
| `.codex` | Codex agent configuration and hooks | Active tooling | Preserve the same repository guardrails used by supported agent tools |
| `.claude/hooks`, `.claude/settings.json`, `.agents/commands`, `.agents/rules`, and `.agents/hooks.json` | Agent/editor configuration | Active tooling | Must preserve repository guardrails across supported tools |
| `.devcontainer` and `.zed` | Developer environment | Active tooling | Reproducible local setup; not a deployment environment |
| `.husky`, `.lintstagedrc.mjs`, and `.turbo` | Local quality and task orchestration | Active tooling | Fast feedback supplements, but does not replace, CI |
| `scripts/sutron-collector/capture` | Sutron field-capture procedure and scripts | Governed | Promoted from the former `.capture-tools` scratch directory after field validation; that scratch copy is retired |

| Root configuration | Classification | Lifecycle rule |
| --- | --- | --- |
| `CONTEXT.md` | Domain vocabulary and decisions | Active reference; update when the project's ubiquitous language or domain decisions change |
| `package.json`, `pnpm-workspace.yaml`, `turbo.json`, `biome.jsonc`, and `knip.json` | JavaScript workspace and quality policy | Change with affected workspaces and CI |
| `pyproject.toml`, `.python-version`, and `uv.lock` | Python workspace and dependency lock | Keep all Python members synchronized |
| `pnpm-lock.yaml`, `.node-version`, and `.npmrc` | JavaScript runtime/dependency lock | Regenerate only through approved package-manager work |
| `.dockerignore`, `.editorconfig`, `.gitattributes`, and `.gitignore` | Repository hygiene and build context | Review broad pattern changes for hidden artifacts |
| `skills-lock.json` | Agent skill dependency lock | Update through the skill-management workflow |

These rows deliberately classify support and governance surfaces without turning
them into delivery initiatives. Root configuration changes inherit the portfolio
classification of the application, client programme, or engineering capability
they affect.

## Independent operational stacks

| Repository surface | Classification and owner | Lifecycle | Boundary |
| --- | --- | --- | --- |
| `surface` | GMS CDMS flavor of upstream SURFACE | Independent operational stack | Own database, Compose lifecycle, upgrade process, backups, and service acceptance |
| `wis2box` | GMS WIS2 deployment configuration using upstream images | Independent operational stack | Own data directory, credentials, Compose lifecycle, monitoring, and upgrade process |

Barrels may operate hosting, backups, monitoring, connectors, and support under
agreement. That does not make the upstream systems Barrels products or permit
the main platform deployment to mutate their lifecycle. Integration occurs at
documented data boundaries.

## Research, training, and reference assets

| Repository surface | Classification | Lifecycle | Promotion rule |
| --- | --- | --- | --- |
| `geonetcast` | GMS training and satellite/NWP reference material | Reference | Adopt a script into operations only with an owner, supported runtime, tests, monitoring, and data rights; `scripts/gnc-collector` is the operational path for receiver imagery |
| `notebooks` | Data exploration | Research | Results are non-operational until converted to a reviewed package, service, or procedure |
| `docs/internal/reports` | Source reports and evidence | Reference | Preserve provenance; derived commitments live in an approved plan |
| `docs/agent-configuration-guide.md` | Agent-workspace design tutorial | Reference | Keep aligned with the configuration it teaches, or retire it when the tooling moves on |
| `docs/archive` | Finished or superseded documents, each with an archive note naming its current source | Archived | Read for history only; never cite as current state |
| `VENDORED.md` | Vendored-system provenance and upgrade policy | Active reference | Update when a vendored release or ownership boundary changes |

## Planned identities not present as applications

| Planned surface | Classification | Horizon | Creation gate |
| --- | --- | --- | --- |
| Barrels Health (`health.barrels.gd`, port 3042) | Barrels product, accepted 18 Nov 2026 ([ADR-0062](../adr/0062-health-records-foundation.md)) | Now: nothing built yet | No real patient data before the ADR-0062 go-live gate |
| Barrels Shop (customer-facing, `shop`, port 3008) | Barrels product option | Explore | Separate product discovery and investment approval |
| Barrels Human Resource | Barrels product (investment approved 2026-10-18) | Next | Stays inside `apps/web/gaa-admin` until built; decision 2026-10-21: a separate multi-organisation HR app at `hr.barrels.gd` with the organisation in the path (`/<orgSlug>/...`), port 3016 (ADR-0043). Organisation-scoped HR built from shared workforce code; launch needs GAA pilot evidence, signed licence, tenant isolation, support and pricing |
| Streaming/media application | Barrels product option | Explore | Audience, rights, economics, operating model, and architecture approval |

Reserved ports, package names, hosts, or images prevent naming collisions; they
do not authorize implementation or create delivery commitments.

## Repository-wide dependency rules

1. Product/client packages may depend on brand-neutral platform packages;
   platform packages must not depend on product/client packages.
2. Application identity and authorization are explicit; a shared login is not
   shared access.
3. Client operational data retains its institutional owner regardless of which
   Barrels-operated database or UI holds it.
4. Generated artifacts follow their source contract. Vendored stacks follow
   their recorded upstream lifecycle.
5. Research/reference code never enters an operational path without an adoption
   gate.
6. Each new workspace or top-level operational directory must be added to this
   map in the same change.

## Coverage and maintenance

Run `pnpm docs:check-portfolio` after adding, removing, or renaming a workspace
or governed top-level surface. The check verifies that every discovered JS and
Python workspace and every required operational root appears in this map, that
the three authoritative views link to one another, and that prohibited
client-as-product claims do not return.

Update lifecycle evidence when a prototype becomes active, an active surface is
retired, an ADR changes the boundary, or institutional acceptance is recorded.
Do not infer production status from a package manifest, passing tests, or a
completed interface.

### Planned PWA surfaces

Janitor and Bus now exist as Barrels crew apps (`apps/pwa/janitor` and `apps/pwa/bus`, ADR-0079, above). A separate GMS PWA is planned; its path and deployment are not yet selected. It belongs to GMS public services. They call FastAPI business capabilities directly (the Hono stub was retired, ADR-0015), with Payload retaining CMS ownership. See the [implementation guide](../exec-plans/gaa-modular-monolith-implementation.md).
