# Turborepo remote cache (Cloudflare R2)

CI and local runs share Turborepo task results through a cache served by the
`turbo-cache` Worker (`infra/workers/turbo-cache`) from an R2 bucket. Decision and
trust model: ADR-0053 (amended 18 Dec 2026, #2615). The Worker is deployed by hand.

## How it behaves

- `GET`, `HEAD` and `PUT /v8/artifacts/:hash`, `POST /v8/artifacts/events` (ignored) and
  `GET /v8/artifacts/status`, as the Turborepo CLI expects.
- Artifacts live at `<team>/<hash>`; the team is the `teamId` or `slug` the CLI sends
  (`TURBO_TEAM`). Bodies over 200 MiB are refused.
- The **read** token may `GET` and `HEAD`; the **write** token may also `PUT`.
- In CI (`.github/actions/setup-node`, used by the three Turborepo jobs of `ci-web.yml`)
  the write token goes to pushes on `dev`, `staging` and `main`; the read token goes to
  `pull_request` and `merge_group`. With `TURBO_API` or the token empty, or the Worker
  down, Turborepo runs on its local cache and nothing fails.

## Owner setup (once)

1. Create the R2 bucket `turbo-cache` in the Cloudflare account.
2. From `infra/workers/turbo-cache`: `pnpm exec wrangler deploy`.
3. Set the two Worker secrets (generate each with `openssl rand -hex 32`):
   `pnpm exec wrangler secret put READ_TOKEN` and `pnpm exec wrangler secret put WRITE_TOKEN`.
4. Repository variables: `TURBO_API` = the Worker URL (no trailing slash) and
   `TURBO_TEAM` = any short name (the CI action defaults to `barrels` when unset).
5. Repository secrets: `TURBO_CACHE_READ_TOKEN` = the read token,
   `TURBO_CACHE_WRITE_TOKEN` = the write token. `TURBO_REMOTE_CACHE_SIGNATURE_KEY` stays.
6. Optional: an R2 lifecycle rule that deletes objects after 30 days.

## Check it works

Run CI twice on the same commit on `dev` (re-run the web jobs). The second run's
Turborepo summary shows `FULL TURBO`. From a pull request, a run on a commit `dev`
already ran shows remote hits too. A `PUT` with the read token returns 403.

## Rotating a token

Set the new value with `wrangler secret put`, then update the repository secret. Rotating
the signing key invalidates existing artifacts and costs one cold run.
