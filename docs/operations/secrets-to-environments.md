# Move repository secrets into branch-locked environments (#3436)

**Status:** Owner runbook, one-off (about 30 minutes)  
**Owner:** Barrels Grenada engineering  
**Last updated:** 2026-12-10

## Why

A workflow with `workflow_dispatch` runs the file as it exists on the ref the
caller names, including old branches and tags. Repository-level secrets reach
every such run. Anyone holding an Actions-write credential (the planned
promotion token, #3421 and #3422, or a leaked agent token) could dispatch an
old, weaker workflow and read them. An environment with a deployment-branch
policy only releases its secrets to runs on the listed branches, so an old tag
gets nothing.

## Result

| Environment | Branches allowed | Secrets | Used by |
| --- | --- | --- | --- |
| `settings-admin` | `main` | `ENVIRONMENT_SETTINGS_TOKEN` | `environment-settings-drift.yml` › `check` |
| `cloudflare-drift` | `main` | `CLOUDFLARE_DRIFT_TOKEN` (read-only, zone rulesets), `CLOUDFLARE_DRIFT_ZONE_ID` (not set yet; the check skips with a notice until both exist) | `cloudflare-drift.yml` › `check` |
| `image-fix` | `main` | `IMAGE_FIX_APP_PRIVATE_KEY` | `image-scan-daily.yml` › `publish` |
| `staging-e2e` | `main` | `CF_ACCESS_CLIENT_ID`, `CF_ACCESS_CLIENT_SECRET`, `STAGING_E2E_EMAIL`, `STAGING_E2E_PASSWORD`, `STAGING_E2E_TOTP_SECRET` | `staging-smoke.yml` › `smoke`, `journeys` |
| `smokeshow` | `main` | `SMOKESHOW_AUTH_KEY` (not set today; set it if you use the coverage status) | `smokeshow.yml` › `smokeshow` |
| `base-mirror` | `main`, `staging`, `dev` | `GHCR_MIRROR_TOKEN` (new), variable `GHCR_MIRROR_USER` | `mirror-base-images.yml` › `mirror` |
| `staging-contract` | `main` | `STAGING_CONTRACT_MEMBER_EMAIL`, `STAGING_CONTRACT_MEMBER_PASSWORD`, `STAGING_CONTRACT_STAFF_EMAIL`, `STAGING_CONTRACT_STAFF_PASSWORD`, and `STAGING_CONTRACT_ADMIN_EMAIL` and `STAGING_CONTRACT_ADMIN_PASSWORD` if you hold them | `live-contract.yml` › `sweep` |
| `production-contract` | `main` | `PRODUCTION_CONTRACT_MEMBER_EMAIL`, `PRODUCTION_CONTRACT_MEMBER_PASSWORD` (a member-only account, no staff role) | `live-contract.yml` › `production` |
| `turbo-cache` | `dev`, `staging`, `main` | `TURBO_CACHE_WRITE_TOKEN` (the write token of the Turborepo cache Worker, #2615; the read token is the repository variable `TURBO_CACHE_READ_TOKEN`) | `ci-web.yml` › `type-check`, `tests`, `gaa-admin-tests`, declared on a push only |

`CLOUDFLARE_DRIFT_TOKEN` can read the zone's rulesets, and those include the secret
`X-Barrels-Origin` header value in the origin-header transform rule, so reading the
rulesets is reading that secret. Keep the token read-only, scoped to the one zone, and
only in the branch-locked `cloudflare-drift` environment, never at repository level.

All of these environments admit `main` only, except `base-mirror` (`main`, `staging`
and `dev`, because the mirror also runs on push to those) and `turbo-cache` (the same three,
because CI writes the cache on a push to any of them). Each workflow is a schedule, a `workflow_dispatch`, or
a `workflow_run`, and all three run the file from the default branch. (A
`workflow_run` run has `main` as its ref even though it tests `staging`.)

Staying at repository level (accepted):

| Secret | Why it cannot move |
| --- | --- |
| `DOCKERHUB_USERNAME`, `DOCKERHUB_TOKEN` | `pull_request` jobs log in to Docker Hub to avoid pull limits (`ci-api.yml` › `docker`, `surface`; `ci-surface.yml`; `ci-web.yml` › `container-smoke`, `weather-images`). A job on `pull_request` runs on `refs/pull/N/merge`, which no branch policy can match. The push-only users (`mirror-base-images.yml`, `build-*.yml`, `diagnose-dockerhub.yml`) share the same name, so a repository copy must remain. Residual risk: an old workflow can read it, and so can same-repository pull-request code, which runs after the login (`ci-api.yml` login steps). Nothing pushes to docker.io, so the token only needs public read-only access; step 8 rotates it to that. |
| `TURBO_REMOTE_CACHE_SIGNATURE_KEY` | `ci-web.yml` reads it in every run, including `pull_request`, which needs it to verify what it reads from the cache, so it cannot move to an environment. It signs cache entries; it is not a login, and without the write token it cannot plant anything. |

Not moved, because nothing reads it: `ANTHROPIC_API_KEY` (no workflow
references it; `scripts/ci/ai-review.mjs` is not wired to a workflow). Step 5
deletes it.

`production-contract` is separate from the `production` environment on
purpose: `production` accepts only `v*` tags and has a required reviewer, so a
nightly job could never run in it. Create it like the others (step 1, branch
`main`, no required reviewers) and set its two secrets to the production member
account's values (#2927):

```bash
gh api -X PUT "repos/barrels-grenada/grenmet/environments/production-contract" \
  -F 'deployment_branch_policy[protected_branches]=false' \
  -F 'deployment_branch_policy[custom_branch_policies]=true'
gh api -X POST "repos/barrels-grenada/grenmet/environments/production-contract/deployment-branch-policies" \
  -f name=main -f type=branch
gh secret set PRODUCTION_CONTRACT_MEMBER_EMAIL --env production-contract
gh secret set PRODUCTION_CONTRACT_MEMBER_PASSWORD --env production-contract
```

Count: 14 repository secrets today. 10 move, 3 stay (documented above), 1 is
deleted as unused. `GHCR_MIRROR_TOKEN` (new) and `SMOKESHOW_AUTH_KEY` (not set
today) go straight into environments.

## Why the mirror needs a token, and why not an App

`GITHUB_TOKEN` is not gated by environments: an Actions-write credential can
dispatch `mirror-base-images.yml` from any ref (all versions have `packages:
write`) and push under `base/*`. GHCR does not accept GitHub App installation
tokens, so the existing image-fix App cannot be given packages write, and a new
App would not help. The fix is a credential in a locked environment, plus
denying `GITHUB_TOKEN` write access on the packages. The credential is a classic
personal access token with only `write:packages` (and `read:packages`), owned by
a dedicated bot account that has Write on the `base/*` packages.

## Order (nothing goes down in between)

Two facts shape the order. An environment secret overrides a repository secret
of the same name, so you can add the new copy while the old one still works.
And a job that names an environment that does not exist makes GitHub create it
with no branch policy, so the environments must exist, with policies, before
the PR merges.

You need repository admin and `gh` logged in. Replace nothing else; the commands
prompt for each value, so no secret enters shell history.

1. **Create each environment with a branch policy.** Repeat for `settings-admin`,
   `image-fix`, `staging-e2e`, `staging-contract`, `smokeshow` (branch `main`) and
   `base-mirror` (branches `main`, `staging` and `dev`: the mirror also runs on
   push to those):

   ```bash
   ENV=settings-admin   # then image-fix, staging-e2e, staging-contract, smokeshow, base-mirror
   gh api -X PUT "repos/barrels-grenada/grenmet/environments/$ENV" \
     -F 'deployment_branch_policy[protected_branches]=false' \
     -F 'deployment_branch_policy[custom_branch_policies]=true'
   gh api -X POST "repos/barrels-grenada/grenmet/environments/$ENV/deployment-branch-policies" \
     -f name=main -f type=branch
   # base-mirror only: also add the other two branches
   for b in staging dev; do
     gh api -X POST "repos/barrels-grenada/grenmet/environments/base-mirror/deployment-branch-policies" \
       -f name=$b -f type=branch
   done
   ```

   Do not add required reviewers: these jobs run unattended.

2. **Create the bot account token, then add each secret to its environment.**
   First the token for the mirror (a separate GitHub account
   that only owns mirror access). Settings › Developer settings › Personal
   access tokens › Tokens (classic): tick only `write:packages` and
   `read:packages`. GitHub's form also ticks `repo` when you tick
   `write:packages`: untick `repo` before generating. Set an expiry (90 days at
   most) and put a reminder in the calendar. `base-mirror` admits `dev` and
   `staging` as well as `main`, so this token is only as safe as workflow
   changes on those branches: keep the expiry short. Give the bot account no
   repository or team role: a classic `write:packages` token reaches every
   package the account can write, so the account must be able to write only
   the `base/*` packages (granted in step 7).

   Then add the secrets (same values as today; `gh` cannot
   read the repository copy, so use your password store):

   ```bash
   gh secret set ENVIRONMENT_SETTINGS_TOKEN --env settings-admin
   gh secret set IMAGE_FIX_APP_PRIVATE_KEY  --env image-fix
   for s in CF_ACCESS_CLIENT_ID CF_ACCESS_CLIENT_SECRET STAGING_E2E_EMAIL STAGING_E2E_PASSWORD STAGING_E2E_TOTP_SECRET; do
     gh secret set "$s" --env staging-e2e
   done
   # Install the bot token only after step 7 (package access) grants the bot
   # Write. Until then the workflow still pushes with its GITHUB_TOKEN
   # fallback, so mirroring keeps working. Skip this line for now:
   # gh secret set GHCR_MIRROR_TOKEN --env base-mirror
   gh variable set GHCR_MIRROR_USER --env base-mirror --body "<bot account name>"
   gh secret set SMOKESHOW_AUTH_KEY --env smokeshow      # only if you use it
   for s in STAGING_CONTRACT_MEMBER_EMAIL STAGING_CONTRACT_MEMBER_PASSWORD \
            STAGING_CONTRACT_STAFF_EMAIL STAGING_CONTRACT_STAFF_PASSWORD; do
     gh secret set "$s" --env staging-contract
   done
   ```

   The repository copies keep working until step 5.

3. **Check the setup without values:**

   ```bash
   for e in settings-admin image-fix staging-e2e staging-contract smokeshow base-mirror; do
     gh api "repos/barrels-grenada/grenmet/environments/$e/deployment-branch-policies" --jq '[.branch_policies[].name]'
     gh secret list --env "$e"
   done
   ```

   Each policy must list only `main` (`base-mirror`: `main`, `staging`, `dev`).

4. **Merge the PR** (owner-merge) and let it reach `main` through the normal
   promotion. Until then `main` still has the old workflows, which keep using
   the repository copies. Do the verification below after the merge reaches
   `main`, because schedules and dispatches run the file on `main`.

5. **Verify once per workflow with a fresh run**, then delete that workflow's
   repository copy only when its run succeeded and the run page shows the
   environment name. Never use `gh run rerun`: it replays the file as it was
   before the merge and proves nothing.

   | Workflow | Verify with | Then delete |
   | --- | --- | --- |
   | `environment-settings-drift.yml` | `gh workflow run environment-settings-drift.yml --ref main`; the `check` job passes | `gh secret delete ENVIRONMENT_SETTINGS_TOKEN` |
   | `live-contract.yml` | `gh workflow run live-contract.yml --ref main`; the `sweep` job signs in as member and staff (it now fails, not skips, if either is missing) | the `STAGING_CONTRACT_*` secrets |
   | `staging-smoke.yml` | no dispatch exists; wait for the next fresh Staging Pipeline run on `staging` (the next hourly weekday cut). `smoke` and `journeys` must pass with zero skipped tests; they now fail when a secret is empty | `CF_ACCESS_CLIENT_ID`, `CF_ACCESS_CLIENT_SECRET`, `STAGING_E2E_EMAIL`, `STAGING_E2E_PASSWORD`, `STAGING_E2E_TOTP_SECRET` |
   | `image-scan-daily.yml` | `gh workflow run image-scan-daily.yml --ref main`; `publish` only runs when a fix is needed, so if it is skipped keep the repository copy until the first real fix PR succeeds | `IMAGE_FIX_APP_PRIVATE_KEY` |
   | `mirror-base-images.yml` | `gh workflow run mirror-base-images.yml --ref main`; the `mirror` job shows `base-mirror` and passes (until step 7 it pushes with the `GITHUB_TOKEN` fallback, so a red run here is not expected). Proof of closure is step 7, not this run | nothing (the token is new) |
   | `smokeshow.yml` | the next CI run on `main`; skip if you do not use the key | nothing |

   Also delete the unused `ANTHROPIC_API_KEY` now: `gh secret delete
   ANTHROPIC_API_KEY` (it is read by no workflow). Delete the others with
   `gh secret delete NAME`. Leave `DOCKERHUB_*` and
   `TURBO_REMOTE_CACHE_SIGNATURE_KEY` alone.

6. **Prove the lock, and list what is left.** Dispatch one workflow from a
   branch that is not `main`, for example `gh workflow run
   environment-settings-drift.yml --ref dev`. The job must be refused with
   "branch is not allowed to deploy to settings-admin" and receive no secret.
   Then list the repository secrets; exactly these must remain:

   ```bash
   gh secret list --repo barrels-grenada/grenmet
   # DOCKERHUB_TOKEN, DOCKERHUB_USERNAME, TURBO_REMOTE_CACHE_SIGNATURE_KEY
   ```

   Anything else is a leftover copy: delete it.

7. **Close the mirror's `GITHUB_TOKEN` path** (#3428 residual). Do this before
   you install the bot token.
   1. For each package under `base/*` (GitHub › your organisation › Packages ›
      the package › Package settings › Manage Actions access), set this
      repository's role to **Read** (or remove it), and give the bot account
      **Write**.
   2. Now install the token: `gh secret set GHCR_MIRROR_TOKEN --env
      base-mirror`. The login name comes from `vars.GHCR_MIRROR_USER`, whichever
      password is used, so a login line naming the bot proves nothing.
   3. Prepare two throwaway branches. `extra_ref` names a branch that the
      `plan` job checks out (not a digest): each branch pins a new, not yet
      mirrored digest of an image that is **already** mirrored under `base/*`
      (a new image name would create a new package and succeed, which is the
      accepted residual below). Use a different digest on each branch.
   4. Positive test: dispatch `mirror-base-images.yml --ref main` with
      `extra_ref` set to the first branch. The `Copy images by digest` step
      must push that digest (with `GHCR_MIRROR_TOKEN`). A run where every
      image is already present never pushes and proves nothing.
   5. Negative test: dispatch a tag created before this PR merged (the old
      workflow, which pushes with `GITHUB_TOKEN`) with `extra_ref` set to the
      second branch. It passes only when the `Copy images by digest` step logs
      `denied` or 403 for that target. A run that fails earlier (for example in
      `plan`) proves nothing: fix the input and repeat. If the copy succeeds,
      the package still grants this repository Write: fix the package
      settings and repeat. Delete both throwaway branches afterwards.
   6. A follow-up change then removes `packages: write` and the `GITHUB_TOKEN`
      fallback from `mirror-base-images.yml` (the TODO in that file).

   Accepted residual risk, pending the owner's package settings: an old ref can
   still create a NEW `base/*` package with `GITHUB_TOKEN` (the first mirror run
   did), because a package that does not exist yet has no access list to
   restrict. Impact is bounded: each version re-validates source and target.
   Closing it needs the organisation's package-creation settings.

8. **Rotate the Docker Hub token to public read-only.**
   1. Docker Hub › Account settings › Personal access tokens › New access
      token, access permissions **Public Repo Read-only**. Name it
      `grenmet-ci-readonly`.
   2. `gh secret set DOCKERHUB_TOKEN` with the new value (and `DOCKERHUB_USERNAME`
      if the account differs).
   3. Verify with fresh runs: a pull request that touches `apps/api` (the
      `Docker Build` job) and `gh workflow run mirror-base-images.yml --ref
      main`; both must log in and pull without a 401 or 429.
   4. Only then revoke the old token in Docker Hub.
   5. Confirm: `gh secret list` still shows `DOCKERHUB_TOKEN` with today's date.

9. Then continue with #3428 and #3422, and create the promotion token.

## Rollback

If a run fails for a missing secret, the repository copy is still there until
step 5 (the release-gate jobs now fail rather than skip, so a missing secret is loud), so nothing has stopped. After step 5, re-add the value to the
environment (step 2) and re-run.

## Keeping it this way

`scripts/guardrails/workflow-secret-environments.test.mjs` fails when a job
reads a secret that is not on its short allowlist without declaring an
`environment:`. To add a new secret, give it an environment; to allowlist a
repository-level one, write the reason in that test and in the table above.

Out of scope here: workflows that call others with `secrets: inherit`
(`dev-images.yml`, `pipeline-*.yml`, `deploy-*.yml`) pass the repository
secrets listed above to the called workflow; the called deploy jobs hold their
own environments.
