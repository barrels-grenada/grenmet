# Cloudflare as code (OpenTofu)

ADR-0083, issue #2697. First slice: the **staging** root and the `web-host`
module, for the staging Worker custom domains and Access applications of
gmsdash and gaa-admin. Zone, production, R2, rulesets and workflows are later
slices.

## Layout

| Path | What |
| --- | --- |
| `modules/web-host` | One host: Workers custom domain (`target`) and an optional Access application with an allow policy. `target` is `none` or `worker` for now |
| `staging` | `gmspro.staging.barrels.gd` and the old `gmsdash.staging.barrels.gd` (both Worker `gmsdash-web-staging`, no Access: it has its own password gate, #3638) and `gms.staging.barrels.gd` (Worker `gaa-admin-web-staging`, Access), `hr.staging.barrels.gd` (`hr-web-staging`, Access) and `ops.staging.barrels.gd` (`ops-web-staging`, Access); all targets default to `none` |

`weather.staging.barrels.gd` is left out: weather stays on Docker (decision of
11 Dec 2026, `docs/operations/gms-on-workers.md`). Both targets default to
`none`, so merging this changes nothing; a cutover PR sets
`gmspro_target = "worker"` (and `gmsdash_target` for the old host while it redirects, #4264) and a rollback PR sets it back.

## Secrets

None in the repo. The API token is `CLOUDFLARE_API_TOKEN`, the state keys are
`AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY` (R2 API token), all environment
variables. The allowed Access emails are set with `TF_VAR_gaa_admin_access_emails`
or an untracked `*.auto.tfvars`; likewise `TF_VAR_hr_access_emails` and `TF_VAR_ops_access_emails`. State and plans are encrypted client-side with
the `TF_ENCRYPTION` environment variable (OpenTofu state encryption, `pbkdf2`
key provider plus `aes_gcm`; the passphrase is the owner's secret).

## Tokens (ADR-0083 item 7, created by the owner)

Account-owned, 180-day expiry, one set per environment. Create at
https://dash.cloudflare.com/profile/api-tokens (account tokens: Manage Account, Account API Tokens).

| Token | Scopes |
| --- | --- |
| Plan token (read-only) | Account: Workers Scripts Read, Access: Apps and Policies Read, Zone: Read, DNS Read |
| Staging apply token | the above with Edit for Workers Scripts, Access: Apps and Policies, plus Workers Custom Domains edit |
| State key | R2 API token with Object Read and Write on the state bucket only: https://dash.cloudflare.com/?to=/:account/r2/api-tokens |

The plan token also needs the state bucket key (read). The R2 bucket is made at https://dash.cloudflare.com/?to=/:account/r2/overview.
State locking uses `use_lockfile` (needs OpenTofu 1.10 or newer; `required_version` is set accordingly). Encryption is enforced: `init`, `plan` and `apply` fail without `TF_ENCRYPTION`.

## Format and validate (no credentials needed)

```bash
cd infra/cloudflare/tofu
tofu fmt -check -recursive
cd staging
tofu init -backend=false     # downloads the provider only
tofu validate
```

Plan (needs the owner's token and state bucket):

```bash
cd infra/cloudflare/tofu/staging
export CLOUDFLARE_API_TOKEN=...  AWS_ACCESS_KEY_ID=...  AWS_SECRET_ACCESS_KEY=...
export TF_VAR_account_id=...  TF_VAR_zone_id=...
tofu init \
  -backend-config="bucket=<state-bucket>" \
  -backend-config="endpoints={s3=\"https://<account_id>.r2.cloudflarestorage.com\"}"
tofu plan -lock=false
```

Commit `.terraform.lock.hcl` after the first `tofu init` so the provider hash
is pinned too (not generated in this slice: `tofu` is not installed on the
build machine, so this PR was not validated by a run; first `fmt`/`validate`
is on the owner's or CI's side).

## Import plan (nothing is destroyed or changed by hand-made resources)

Rule from ADR-0083: an import PR merges only if `tofu plan` shows imports and
no add, change or destroy. Do these in order, one host at a time.

1. Find out what exists (dashboard, read only):
   - Custom domains: [Workers and Pages](https://dash.cloudflare.com/?to=/:account/workers-and-pages), the Worker, Settings, Domains and Routes. Per the runbooks the staging Worker domains may not be attached yet.
   - Access: [Zero Trust, Access, Applications](https://one.dash.cloudflare.com/?to=/:account/access/apps). Expect one for `gms.staging.barrels.gd` only; the runbook says to delete any for gmsdash.
2. **A hand-made Access app for `gms.staging.barrels.gd` already exists** (the runbook asked for one): import it and its policy first, before anything else, so apply updates it instead of creating a second app. Same rule for any existing custom domain.
2b. **Already attached** (target must then be `worker`): set the target, then add an `import` block in `staging/imports.tf` for each existing resource, with the ids from the API (`GET /accounts/{account_id}/workers/domains`, `GET /accounts/{account_id}/access/apps`, `.../access/policies`). Import id formats are in the provider docs for the pinned version; check them against `tofu plan` output rather than guessing. Use `tofu plan -generate-config-out=/tmp/cf-staging-generated.tf` (outside the repo: the output holds staff emails, and `generated.tf` is gitignored as a backstop; delete the file after copying the non-personal parts) to see drift against the module, then adjust the module until the plan is imports only.
3. **Not attached yet**: leave `target = "none"`. The Access application for `gms.staging.barrels.gd` is created by apply (additive; nothing serves through it until the domain exists). `gaa_admin_access_emails` is required: leaving it empty fails validation, and a Worker target without Access fails a precondition. Attaching the domain is then the cutover PR.
4. A DNS record already exists for each staging host (Traefik). Attaching a Workers custom domain makes Cloudflare replace it, which is the cutover (runbook step "add the Custom Domain"). The DNS records themselves belong to the `zone` root (slice 4); until then do not manage them here, so this root cannot plan a record destroy.

## Open and design notes

- Provider: ADR-0083 already settles OpenTofu and the Cloudflare provider; the exact version (`5.11.0` in `staging/versions.tf`) is the one thing to confirm at first `tofu init`. If it does not resolve or a resource attribute differs in that release, fix the pin in the same PR (v5 resource names are used: `cloudflare_workers_custom_domain`, `cloudflare_zero_trust_access_application`, `cloudflare_zero_trust_access_policy`).
- Workflows (`cloudflare-plan.yml`, apply, drift) and the provider allowlist guardrail are slice 3 and live under `.github`, owner-merge. Not in this PR.
