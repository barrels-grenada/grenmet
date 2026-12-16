# ADR-0083: Cloudflare configuration as code

## Status

Accepted 10 Dec 2026 (owner decision; refs #2697), except the open items listed below. Slice 2 has started (staging root and `web-host` module for gmsdash and gaa-admin, `infra/cloudflare/tofu/README.md`); the rest is not built.
The slices are listed at the end. Amends [ADR-0073](0073-web-front-ends-on-cloudflare.md)
(see its amendment of 10 Dec 2026).

## Context

Cloudflare now fronts every Barrels host: DNS, Pages projects, Workers custom
domains, Access apps, R2 buckets, zone rulesets and TLS settings. Today these
are changed by hand in the dashboard or by scripts under
`scripts/production/cloudflare_*.py`. A hand edit leaves no review, no history
and no rollback, and ADR-0073 plans a long series of host cutovers, each of
which is a DNS and routing change that must be reviewable and reversible.

Data stays governed by [ADR-0033](0033-data-ownership.md): GAA and GMS own their
data and Barrels Grenada processes it. Moving object storage and backups to R2
changes where that data is processed, so it needs a processing notice first.

## Evidence

- **Facts:** the host list already lives in
  `packages/ui/src/lib/service-catalogue.json`; the redirect allowlist, origin
  header hosts and cache rule hosts repeat it by hand in scripts (high).
  Worker code and bindings already live in `wrangler.jsonc` per app (high).
- **Interpretation:** a declarative tool with a plan step fits the cutover
  model: change one `target`, review the plan, revert the PR to roll back
  (best practice).
- **Uncertainty:** provider coverage of every zone setting in use; the import
  step shows this before anything is applied (medium).

## Options considered

| Option | Verdict |
| --- | --- |
| Dashboard and Python scripts as today | No review, no drift detection, no rollback. Rejected. |
| Terraform | Same model, but a source-available licence. Rejected for OpenTofu. |
| Pulumi or CDK for Terraform | A second language and runtime for a declarative job. Rejected. |
| Wrangler only | Covers Workers, not DNS, Access, rulesets or R2 settings. Kept for Worker code only. |
| OpenTofu with the pinned Cloudflare provider | Chosen. |

## Decision

1. **Tool.** OpenTofu with the Cloudflare provider pinned to an exact version
   and checked by a provider allowlist guardrail. State and plan files are
   encrypted client-side. State lives in an owner-created R2 bucket.
2. **Layout.** `infra/cloudflare/tofu/` holds `modules/web-host`, `zone`,
   `staging` and `production`. The `web-host` module takes
   `target = droplet | worker | pages`. Changing the target is the cutover;
   reverting that PR is the rollback.
3. **Ownership split.**
   - OpenTofu owns DNS, Workers custom domains, Access apps and policies, R2 buckets
     with CORS and lifecycle rules, zone rulesets and zone TLS settings. It
     also owns Pages projects and domains and the certificate pack (first
     pass; open, see Open items).
   - `wrangler.jsonc` keeps Worker code, bindings and plain variables.
   - Worker secret values are never in the repo or the state. Only their names
     are recorded, checked against `wrangler secret list`.
   - Turnstile stays outside this scope.
4. **Generated host list.** The redirect allowlist, origin-header hosts and
   cache-rule hosts are generated from `service-catalogue.json`, not repeated.
5. **Workflows** (owner-merge files):
   - `cloudflare-plan.yml` runs on same-repo PRs with a read-only token: format,
     validate, the provider allowlist check and `plan -lock=false`.
   - `cloudflare-apply.yml` applies the zone and production roots on a published `v*` release,
     after ref validation, in the production environment with its reviewer
     (decided). The staging root applying when the `staging` branch moves is
     proposed (open, see Open items). A plan job runs first and the apply uses the encrypted plan. One
     concurrency group per root; GitHub-hosted runners only.
   - `cloudflare-drift.yml` runs a weekly read-only plan. A non-empty plan
     opens or updates one drift issue.
6. **Dashboard edits are break-glass only.** Any hand edit is imported into
   code within 24 hours; the weekly drift plan is the backstop.
7. **Tokens.** Account-owned, least privilege, one set per environment, 180-day
   expiry, created by the owner: a read-only plan token (plus read access to
   the state bucket), an apply token for staging, and an apply token for
   production (adding zone settings, rulesets and SSL). Worker deploy tokens
   and the Pages preview token are unchanged.
8. **Import first.** Existing resources are imported with generated config and
   import blocks. An import PR merges only when the plan shows only imports and
   no add, change or destroy.

## Consequences

- Every Cloudflare change is a reviewed PR with a plan, history and rollback;
  cutovers in ADR-0073 become infrastructure-as-code PRs.
- The `scripts/production/cloudflare_*.py` scripts are retired once their
  checks move into the drift workflow.
- Release applies for zone and production wait for the production reviewer, so
  an urgent change goes through break-glass and is imported afterwards.
- The state bucket and tokens are new things to protect and rotate.
- Three questions stay open; see Open items.

## Open items

Not yet decided by the owner. Until decided, the first pass applies.

1. **Staging edge certificate and zone isolation.** Options: keep staging in
   the production zone with Advanced Certificate Manager (first pass), or give
   staging its own zone, which drops that add-on and saves about $10 a month
   at list price. Recommendation: keep for now, revisit after phase 4 of
   ADR-0073.
2. **Pages project build ownership.** Options: repo-built projects with
   OpenTofu managing settings and domains only (first pass), or OpenTofu
   owning the build configuration too. Recommendation: repo-built, code
   manages settings.
3. **Staging apply trigger.** Options: apply the staging root when the
   `staging` branch moves, or only on manual dispatch. Recommendation: apply
   when `staging` moves, in the `cloudflare-staging` environment.

## Rollback

Revert the PR. On staging, the revert applies when it reaches the staging root's
trigger (see Open items). For the zone and production roots a merged revert is not
enough: those apply only on a published `v*` release, so publish the release that
carries the revert and approve the production environment. If the pipeline itself fails,
use the dashboard under break-glass, then import the result within 24 hours.
The whole approach can be abandoned without outage: the resources exist
independently of the state, so deleting the state bucket and workflows returns
to manual management.

## Slices

0 this ADR and the ADR-0073 amendment; 1 owner bootstrap (bucket, keys,
tokens, environments, billing alert); 2 scaffold and staging import; 3
workflows and guardrail; 4 zone and production import; 5 retire the Python
scripts and generate the allowlist; 6 host cutovers; 7 remove moved compose
services after one clean release; 8 object storage to R2; 9 staging rebuild at
2 GB; 10 optional Cloudflare Tunnel in front of Traefik.
