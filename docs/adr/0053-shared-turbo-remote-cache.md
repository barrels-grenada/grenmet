# ADR-0053: Shared, signed Turborepo remote cache for local runs and CI

## Status

Accepted — 2026-10-26. Amends the CI cache bullet of ADR-0019 ("A GitHub Actions
cache is enough: no remote-cache service, secrets or vendor").

Amended 2026-12-18 (#2615): the cache moved from Vercel to a Cloudflare R2 bucket
behind our own Worker; see "Amendment 2026-12-18" at the end. Where the text below
names Vercel, OIDC tokens or Vercel policies, the amendment replaces it.

## Context

The owner wants changes to reach dev, staging and production as fast as possible
(issue #750) and works from a laptop, cloud sessions and a phone. ADR-0019 cached
Turborepo task results per CI job in the GitHub Actions cache. That cache is not
shared between jobs, between CI and local runs, or between agent worktrees, so a
type-check or test an agent already ran locally runs again in CI, and every job
saves a fresh entry against the repository's 10 GB cache limit.

The owner decided on 26 October 2026 to use Vercel's free remote cache with
signed artifacts. A security review the same day found that a stored Vercel token
would let any pull-request job act on the owner's whole Vercel team (which also
hosts a client site), and that a "read-only" setting in the workflow is only a
request. The owner then chose short-lived OIDC tokens limited to trusted branches
(option 4 in the review thread).

## Evidence

- **Facts:**
  - Turborepo 2.11.8 supports a remote cache through `TURBO_TOKEN` and `TURBO_TEAM`
    ([Turborepo CI docs](https://turborepo.dev/repo/docs/ci)), signed artifacts with
    `remoteCache.signature` and `TURBO_REMOTE_CACHE_SIGNATURE_KEY`, and cache modes
    through `TURBO_CACHE` (for example `local:rw,remote:r`). High.
  - Measured locally on 26 October 2026 with signing on: a task run from an empty
    local cache with `TURBO_CACHE=local:rw,remote:r` was a remote hit and replayed in
    1.7 s; with a wrong signing key the same artifact was refused and the task ran;
    with no key the task still passed and Turborepo only warned that it could not
    sign. High.
  - Vercel's remote cache has no charge on the account's plan. Medium (vendor
    terms can change).
  - Vercel's OIDC login exchanges a GitHub OIDC token for a short-lived Turborepo
    access token that "only grants access to Vercel Remote Cache" and is associated
    with the team, not a person ([Vercel docs](https://vercel.com/docs/monorepos/remote-caching/external-ci-cd)).
    A policy can be restricted to a repository and a branch or workflow. High.
- **Interpretation:**
  - A pull-request run carries a `pull_request` OIDC subject, so policies limited to
    the `dev` and `staging` branches never issue it a token: it cannot write to the
    cache whatever its workflow says. Best practice (the same design Next.js uses).
  - Signing means entries without the owner's key are refused, so a leaked token alone
    cannot plant results. Best practice.
  - Forks and Dependabot receive no secrets and no OIDC permission and run with the
    local cache only. Heuristic.
- **Uncertainty:** how Vercel matches the branch claim in its policy form (exact
  branch or pattern, and whether a tag or branch named like a trusted one could match;
  the owner proves this with a refused test from a feature branch before merging); release runs (`refs/tags/*`) have no policy yet and fall back to
  the local cache; the signing key is still a repository secret readable by any
  same-repository pull request, but without a token it cannot be used to write.
  Medium.

- **Accepted risks (security review of 26 October 2026):**
  - Code that runs inside a trusted job (a compromised npm dependency or a malicious
    merged test) holds the short-lived token and the signing key together and could
    upload correctly signed results, for example a forged passing `test` or
    `type-check`, or package `dist/**` that the owner's laptop later replays. Images are
    not affected: no Dockerfile receives the token and the `build` job does not enable
    the remote cache. Mitigations: pinned action SHA, token revoked at job end, only
    three jobs, trusted branches only. Medium confidence, low likelihood.
  - The signing key is a repository secret readable by any same-repository pull
    request. Without a token it can neither read nor write the remote cache. Moving it
    to a GitHub environment restricted to `dev` and `staging` would harden this, at the
    cost of changing the OIDC subject to `environment:<name>` and the Vercel policies.
  - The owner's `turbo login` token on the laptop is a user token, probably wider than
    cache-only. Local runs therefore default to reading the remote cache but not writing
    it (`TURBO_CACHE=local:rw,remote:r`); CI is the only writer.

## Options considered

1. **Keep the per-job GitHub Actions cache (ADR-0019).** No secrets or vendor; no
   sharing between jobs, CI and local runs; churns the 10 GB repository cache.
2. **Self-hosted or GitHub-cache-backed remote cache** (for example a cache server
   action). Free and in-house, but another component to run or trust, and local
   runs cannot reach a GitHub Actions cache.
3. **Vercel remote cache, signed, with short-lived OIDC tokens on trusted branches
   (chosen).** Shared by CI jobs, local runs and agent worktrees; no stored Vercel
   token; one signing key to manage; a vendor dependency that degrades to local
   caching if it is unavailable.

## Decision

Use Vercel's remote cache with `"remoteCache": { "signature": true }` in
`turbo.json`. In CI, the three jobs that run Turborepo (type-check, TypeScript tests,
gaa-admin tests) log in with `vercel/setup-turborepo-remote-cache-action`, pinned to a
commit, through the shared `setup-node` action (`turbo-remote-cache: "true"`), only on
events other than `pull_request`, and never fail the job if the login is refused. The
Vercel team has one Turborepo CLI policy per trusted branch (`dev`, `staging`). Those
runs set `TURBO_CACHE=local:rw,remote:rw` and the signing key; pull requests set
`TURBO_CACHE=local:rw` and no key. `pipeline-staging` and `pipeline-prod` grant
`id-token: write` to the web CI they call. No Vercel token is stored in GitHub. Local
runs use `turbo login` and `turbo link` (main checkout) or `TURBO_TEAM` (worktrees),
with the signing key from a private file outside the repository. The GitHub Actions
cache of `.turbo/cache` (ADR-0019) stays as the local layer.

## Consequences

- A task result produced on a trusted branch or on the owner's machine is reused
  everywhere trusted: promotions skip checks `dev` already ran, and local runs skip
  what CI already ran.
- Pull requests do not get remote hits; they keep the per-branch GitHub cache.
- Local runs read what CI produced on trusted branches but do not publish their own
  results by default, so a result computed from unreviewed local code is never replayed
  in CI.
- Adding a trusted branch or the release tags means adding a Vercel policy; until then
  those runs use the local cache.
- Rotating the signing key is an owner task (repository secret and the private key
  file); a rotated key invalidates existing artifacts, which only costs one cold run.
- If the remote cache or the login is unavailable, Turborepo falls back to the local
  cache and runs the tasks; nothing fails.

## Amendment 2026-12-18: Cloudflare R2 replaces the Vercel remote cache

The Vercel account was deleted on 13 December 2026, so the remote cache it hosted
is gone. Owner decision, 18 December 2026: serve the cache from Cloudflare R2.

- **Service.** `infra/workers/turbo-cache` is a small Worker that implements the
  Turborepo remote cache HTTP API (`/v8/artifacts/:hash`, `/events`, `/status`) over an
  R2 bucket named `turbo-cache`, with artifacts stored per `teamId` or `slug`. It is
  deployed by hand, never from CI. Setup: `docs/operations/turbo-remote-cache.md`.
- **Tokens replace OIDC.** Two bearer tokens are Worker secrets: a read token (GET and
  HEAD only) and a write token (also PUT). The Worker compares them in constant time and
  refuses oversized bodies. The write token is also a secret of the GitHub environment
  `turbo-cache`, limited to the `dev`, `staging` and `main` branches, so a branch or a
  modified workflow on any other ref cannot read it. The read token is a repository
  variable (`TURBO_CACHE_READ_TOKEN`), not a secret: it only reads build outputs of a
  public repository, and it cannot write.
- **Who writes.** Only a push (to `dev`, `staging` or `main`) holds the write token: the
  three `ci-web.yml` jobs declare `environment: turbo-cache` on a push and none
  otherwise, and run with `TURBO_CACHE=local:rw,remote:rw`. Pull requests, merge groups
  and release runs get the read variable and `local:rw,remote:r`, so unreviewed or queued
  code can read the cache but never holds a write credential. The shared `setup-node`
  action exports `TURBO_API`, `TURBO_TEAM` and `TURBO_TOKEN` only when the repository
  variable `TURBO_API` and a token are set; otherwise, and whenever the cache is
  unreachable, Turborepo uses the local cache and nothing fails. Signed artifacts stay on:
  every run receives the signing key (a repository secret on the guardrail allowlist), which
  pull requests need to verify what they read. The key without the write token cannot plant
  anything.
- **Accepted risk, changed.** The Vercel policies stopped a pull-request run from ever
  obtaining a write credential. The environment gives the same property for the write
  token: a pull request, even one that edits the workflow, cannot read it. The signing key
  stays a repository secret readable by same-repository pull requests (as before); it
  cannot write without the token. Fork pull requests get no secrets and use the local
  cache.
- **Local runs** use `TURBO_API`, `TURBO_TEAM` and the read token from the owner's
  shell, not `turbo login` (see `docs/web/development.md`).
