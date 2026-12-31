---
name: release
description: "Use when promoting dev to staging, or when the user asks to release, promote or ship to production. Drives the release pipeline dev → staging → main → tagged release with CI gating. Staging promotion is automatic; the skill checks release readiness and stops for the owner before main and production."
allowed-tools: Bash(pnpm *), Bash(turbo run *), Bash(gh *), Bash(git *), Bash(curl *)
---

## Release Promotion

Follow `docs/operations/release-runbook.md`. Work reaches `dev` by PR into `dev`
that the agent merges once CI is green and the review is clean (`/commit` step
4). Staging promotion is automatic (owner, 2-3 Dec 2026): `promote-staging.yml`
opens and merges the staging PR every three hours at :17, day and night,
with `staging-smoke.yml` testing the deploy (smoke and journeys on that exact commit: only a green run marks the tree verified for production, the end-to-end testing decision (#3077); re-run on the same commit with `gh run rerun <run-id> --failed`). Production follows the owner's one daily
approval (morning summary about 07:30 Grenada, `docs/scrum.md` → Release); automatic rollback runs only while `AUTO_ROLLBACK_ENABLED` is `true`. Monitor each staging
deployment. Main merges and production publication/deployment need the owner's
explicit authorization each time. Never bypass protection, hooks, or failing checks.

**Automation:** runs while `PROMOTE_STAGING_ENABLED` is `true` (read it with
`gh variable get PROMOTE_STAGING_ENABLED`). While it is on, do NOT open, edit or
merge the staging PR by hand; do not arm auto-merge. The remaining review is
reading the staging smoke comment (or the `staging-smoke` issue) and the
signed-in checks. Hold it (`PROMOTE_STAGING_HOLD=true`) or turn it off per
`docs/operations/staging-promotion-automation.md`. Section 2 below applies only
when the owner has turned the automation off or held it and asks for a manual
promotion.

**0. Readiness check, before any release request**
Never ask the owner for a release until this passes (Sprint 2 retro, #3971):
`node scripts/ops/release-readiness.mjs --version vX.Y.Z [--sha <staging sha>]`.
It checks staging has commits production lacks, the Commit blog post and
`docs/releases/vX.Y.Z.md` are on staging, CI is green, the `Staging Smoke` run for
that exact sha passed smoke, journeys and verify, no `incident` issue is open, and every public
site on staging serves that commit (`scripts/ops/public-sites.mjs`).
Exit 0 means ready. The release request quotes its report and the Staging Smoke
run link. On a failure, fix it first; do not ask.

**1. Pre-flight**
Start from the current `origin/dev`; never push `dev` yourself. See
`docs/agents/workflow.md` → Merging into dev.

Confirm the latest `dev` CI run on the head is green (`gh run list --branch dev --limit 3`);
if not, triage it first. GitHub CI is the gate and the promotion PR reuses dev's
results when the tree matches (`scripts/ci/promotion-verified.mjs`), so do not
re-run `pnpm check:ci` or `pnpm type-check` locally (if a local run is ever
wanted, go through `~/.local/bin/heavy` and use `turbo run <task> --concurrency=2`: the full run is killed by the
memory cap). Run the `land` skill's pre-merge checklist (`pre-merge.md`), read the promotion diff with
migrations first, and write the release notes while CI runs. Report findings.
Stop and ask if anything is red.

Merges into `dev` carry on at any time, except while Staging Smoke has been red
for more than two hours, when only what rule 2 allows is queued (`docs/scrum.md`
→ Release). The automatic cuts take whatever is on `dev` at each hourly cut. In a manual
promotion, land the last PRs back to back before opening the promotion PR.

**2. dev → staging**
When the owner has asked to promote, create or reuse the promotion PR
(`gh pr create --base staging --head dev`).
Review its complete diff for authorized, finished work. Keep the PR body's
recap current: changed, gates, outcome and friction per `/commit` step 7.
List each contract migration in the promotion diff first, flagged
`⚠ deletes or renames data` with its file path and expand revision
(`grep -l '^CONTRACT = ' <migration files>`; see `docs/api/development.md`). Verify
`dev` still matches the reviewed head, then stop and tell the owner the PR is
ready to merge into `staging`; do not merge it or arm auto-merge. GitHub merges
only once the staging ruleset's required checks pass; `CI Success` and
`Build Web Apps` aggregate every API and web job (see
`docs/operations/release-runbook.md`). If dev advances, review the new head and
update the recap.
On failure, diagnose and fix on a task branch within scope, validate, open a PR
into `dev` and merge it per `/commit` step 4, then update the staging PR.
After the owner merges, monitor `pipeline-staging.yml` and verify its deployed
SHA equals staging head. Then smoke-test what the promotion changed:
- `curl -fsS https://api.staging.barrels.gd/api/v1/utils/health-check/`
- `pnpm ui:screenshots --url https://<app>.staging.barrels.gd --path /` for each
  web app in the promoted diff (hosts in `docs/ports.md`); read the PNGs and
  treat console errors as defects. Aborted `_rsc` prefetches are not.
- Probe new public API routes with `curl`; staging has no `/docs` page.
- Pages behind sign-in: use Claude in Chrome if connected, otherwise list the
  exact pages for the owner (`docs/agents/tool-usage.md`).
Report readiness for authenticated acceptance or actionable failure;
do not claim acceptance from CI alone. Stay quiet while status is unchanged.

**3. staging → main**
After staging acceptance, create/update a PR with `--base main --head staging`.
Put the exact command `gh pr merge <n> --merge --match-head-commit <approved sha>`
in the PR body and tell the owner to merge with it: the head is the moving
`staging` branch, and a UI merge skips the guard. Obtain separate authorization
before merging. Remind the user: merging to main builds nothing extra and does
not deploy prod.

**4. Release**
Determine the next `vX.Y.Z` tag from `gh release list --limit 3` (tags are
three-part, e.g. `v1.0.7`). Draft release
notes from the PRs/commits promoted. Show the exact
`gh release create vX.Y.Z --target main --title "vX.Y.Z" --notes "…"` command and
stop — the user publishes. After publish, watch `pipeline-prod.yml`; note that
a queued deploy job usually means the self-hosted production runner is offline.

**5. Verify**
`curl -fsS https://api.barrels.gd/api/v1/utils/health-check/` and report status.
List the canonical app domains from `docs/deployment.md#canonical-app-domains`
for the user to spot-check.

**Output style:** one short status line per gate as you pass it. At each human
gate, say exactly what to click/run and nothing else.

After a production release, run the review: `docs/operations/release-runbook.md`, step 6.
