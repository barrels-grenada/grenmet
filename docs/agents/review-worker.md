# Subscription review worker

**Status:** Active reference
**Owner:** Barrels Grenada engineering  
**Last updated:** 2026-12-21

The scheduled worker runs in advisory mode: it reviews every open, non-draft,
same-repository PR into `dev`, `staging`, or `main`, regardless of label, CI
state, or whether the branch is up to date. It posts findings as a PR comment
whose header records the exact reviewed head SHA and merge-base. Advisory mode
never publishes commit statuses, merges PRs, or syncs branches. It uses the
existing Codex wrapper with ChatGPT login and claims each PR through the shared
lock-ref mechanism so local and cloud workers cannot both take it. Stale claims
are not automatically taken over. Each invocation still starts at most one new
model review.

## What runs on a schedule, where

These are the only agent jobs on a schedule; no build routine runs
([routines.md](routines.md)). Both run on the owner's always-on Linux host,
MARCUS100, as systemd user timers, each from its own reviewed checkout under
`~/.local/share/grenmet-factory/`.

| Job | Checkout | Timer | Command | Effect |
| --- | --- | --- | --- | --- |
| Review worker | `runner` | `grenmet-review`, 2 minutes after the previous run ends | `node scripts/agents/review-worker.mjs --once --advisory` | Advisory PR comments only |
| Audit worker | `audit-runner` | `grenmet-audit-daily` 05:30 UTC, `grenmet-audit-weekly` Sunday 07:30 UTC | `node scripts/agents/audit-worker.mjs --mode daily\|weekly --publish` | Issues from [advisory-audit.md](advisory-audit.md) checks |

On 12 Dec 2026 the hourly and six-hourly audit timers described in
advisory-audit.md were not installed on that host. Check what is installed
there with `systemctl --user list-timers 'grenmet-*'`, and a run's output with
`journalctl --user -u grenmet-review.service -n 50`.

## Lock churn, holds and Pages builds

Claiming a PR pushes `agent-lock/<n>` to origin and releasing it deletes the
ref. Every push to a branch starts a Cloudflare Pages build on every Pages
project, so a PR the worker re-claimed every run (about every 2.5 minutes)
produced over a thousand deployments on one project (14 Dec 2026, PR #3492).

The worker now takes no lock when nothing could change the outcome:

- **Settled.** After a run that leaves a PR reviewed and not mergeable by the
  worker (advisory mode, or owner-merge files), the worker records the head SHA,
  base SHA, label set and merge mode in `agent-review-settled-<mode>.json`
  beside the review receipts. While all four match, later runs skip the PR
  with no claim. A new push, a moved base or a label change re-opens it.
  `--pr <n> --advisory --retry` forces one attempt by hand and leaves the stored state
  alone.
- **Back-off.** A PR that comes back `waiting` without a review (for example a
  stale base waiting on a branch sync) is retried after 5 minutes, then 10, 20,
  40 and at most every 60 minutes, per head and base.
- **Failed review (advisory mode).** When an advisory review fails or comes back
  incomplete, the worker records it for that PR, head, base and label set and
  takes no claim while the back-off runs: 5 minutes, then 10, 20, 40 and at most
  60. An attempt whose review was posted (the wrapper writes its receipt only
  after the comment is posted) and one that gave no usable review (next point)
  count toward the limit: the third such failure on the same head, base and
  labels is final, with no more attempts by the queue until the head, base or
  labels change, and the worker prints one line saying it has stopped trying.
  `--pr <n> --advisory --retry` is one forced attempt by hand: the stored count
  for the queue is unchanged. An attempt in which the reviewer could not run or
  named an error (for example an outage or the usage limit) is retried with the
  same back-off and never becomes final, so reviews resume by themselves. A new
  head starts again from zero. A review that completed is kept in the advisory
  cache as soon as it finishes, so a later failure in the same run (for example
  the security review) does not repeat it.
- **No usable review (advisory mode).** `codex-review.mjs` exits with status 5,
  posts nothing and writes no receipt when Codex opened no changed source file with
  a command of its own (searches, pipes, joined commands and instruction files such as
  `AGENTS.md` do not count, except in a change of instructions only), when the
  time or output limit ended it after it had started a command, when its answer is
  missing or malformed after that, or when posting is refused before GitHub is
  asked (the private-content or secret check, or a head that is not pushed). It
  counts toward the limit of three, because each attempt uses the reviewer's
  allowance. The three are per head: a new base or label gives no new ones. To see
  how often an answer is thrown away, run
  `journalctl --user -u grenmet-review.service --since -7d | grep -oE 'Codex review (completed|incomplete|rejected)' | sort | uniq -c`;
  a rejected line that also reports many commands that worked was probably a
  real review. After the third, the pull request has no new comment: treat it as
  not reviewed.
- **Diff too large (advisory mode).** When the diff is over the review size
  limit, `codex-review.mjs` exits with status 4, separate from other
  failures. The worker logs `skipped` with the reason "The diff is too large for
  the advisory review.", counts no error, posts no comment and goes on to the
  next PR. The head is settled, so later runs take no claim until the head,
  base or labels change; `--pr <n> --advisory --retry` forces one attempt by hand.
- **Holds.** A PR is skipped, with no claim, while it carries the label
  `hold`, `on-hold`, `do-not-merge`, `needs-info` or `waiting-on-client`, or
  while its description says `do not merge before YYYY-MM-DD` (also
  `hold until` and `held until`) and that date, 00:00 UTC, has not arrived.
  Put the date in the description of any PR held for a date, such as a
  contract migration, and the worker picks it up again on that day.

### Owner step: keep `agent-lock/*` out of Pages builds

Do this in the Cloudflare dashboard (agents do not change Cloudflare). For each
Pages project connected to this repository (Workers & Pages → the project →
Settings → Build → Branch control):

1. Leave the production branch as it is.
2. Under **Preview branch**, choose **Custom branches**.
3. Add an **Exclude** rule: `agent-lock/*`.

If the project builds only listed branches, make sure `agent-lock/*` is not
included. Repeat for every Pages project (the list is in
[pages-cutover.md](../operations/pages-cutover.md) and the dashboard).

## Run and recover

```bash
node scripts/agents/review-worker.mjs --once --dry-run
node scripts/agents/review-worker.mjs --once --advisory
node scripts/agents/review-worker.mjs --pr 588 --include-draft --dry-run
node scripts/agents/review-worker.mjs --pr 588 --advisory --retry
```

Advisory mode is observation-only. The scheduled unit invokes
`--once --advisory`; it will not merge or update a branch, and the CLI rejects
`--advisory --merge`. Reviews remain scoped to the verified same-repository PR
head and complete pinned diff. The reviewer's PR comment records the exact head
SHA and merge-base; no status App identity, required-context pin, or CI result is
needed in this mode. Security review remains required for high-risk labels,
high-risk files, and factory-control files. A private local cache in the runner's
Git metadata records completed code and security comments by PR, head SHA, and
review role. Base advances do not invalidate an exact-head advisory comment.
Incomplete reviews and errors are not cached; the cache is written after each
required review comment is complete, so a later failure in the same run does
not repeat it. `--pr <n> --advisory --retry` bypasses the cache and the settled file for
that one run.

The legacy `--merge` mode remains available for manual use and retains its
status-App, required-CI, up-to-date branch, and owner-only merge safeguards.
It has no merge path of its own: it runs `node scripts/agents/land.mjs <pr>
--merge --head <sha>`, which re-runs the review gate, waits for the required
checks, enqueues into the merge queue and pins `--match-head-commit`.
Draft review must be explicitly selected with `--include-draft`. Legacy merge
mode skips a failed head through its trusted status. API-key login is refused
and inherited API keys are stripped. No additional API spending is enabled.

The Codex model process runs through systemd-run --user in a transient Linux
filesystem namespace. Its home and Windows-mounted files are hidden; only the
per-review workspace and temporary Codex home are writable, while the pinned
source checkout and Node toolchain are read-only. Private temp and a
private user namespace are enabled, and available Docker/DBus sockets are
hidden. GitHub CLI credentials and the status App key are not passed to the
model unit. The temporary Codex home contains only the copied ChatGPT login and
the strict named permission profile. The unit starts Codex through `env -i` with
an explicit environment allowlist; it does not inherit variables from the
systemd user manager. `PrivateDevices`, `ProtectKernelModules` and
`ProtectKernelLogs` are applied when the host supports them. Once per process
the worker runs a control probe (a collected throwaway `systemd-run --user`
unit with only `PrivateUsers=yes`) that must exit 0, then one probe per
property. Exit 0 means supported; exit 218 (`Failed to drop capabilities`, seen
on marcus100 with kernel 7.0 and systemd 259.9) means unsupported, so the
property is omitted and named on stderr. Any other status, error, timeout or
signal fails closed and no review starts. All other properties are always
applied. If systemd isolation cannot start, the review fails closed. Failure
logs name fixed categories only (sandbox unit failed to start, taken from exit
status 218 of the wrapper, usage limit, and so on). Raw model findings are not written to the service log.

The legacy merge mode publishes `Factory review` and `Factory security review`
through the dedicated GitHub App with only `statuses:write` permission on this
repository. In that mode, `Protect dev` must pin both contexts to that App's
integration ID. The worker fails closed if the contexts are unpinned, use different
App IDs, or the local App ID does not match the ruleset. A human GitHub token is
never passed to the status publisher. The worker verifies the App's bot login
using a signed App JWT and matches App-authored statuses to that identity, not the
human CLI login. Advisory mode skips status publishing and the related ruleset
checks.

Branch-sync conflicts are stored locally beside the review receipt in the
runner's Git metadata, keyed by PR head and dev base. The worker skips retries
until either revision changes and continues through other queued PRs after a
conflict while preserving the one-sync-per-run limit.

In legacy merge mode, `Factory review` always represents a completed
independent review. The `risk:high` label, high-risk files and factory-control
files require an independent security review. For other paths the security
context records a deterministic `not-required` decision. Statuses are attached
to the exact commit and PR merge-base. Cached results must match the verified App
bot login and merge-base. The worker rechecks the PR head, merge-base, changed-file
overlap, CI and statuses before merging. `Protect dev` requires current
branches at merge time; the worker syncs one stale PR and waits for fresh CI and
review before another merge can proceed. That
server-side requirement closes the race where `dev` could change after the
worker's final scope check and before GitHub merges the PR. The worker's
loose-policy support remains covered by tests, but is not active for `dev`.

The current `Protect dev` ruleset requires zero pull-request approvals and does
not require code-owner review. Owner-only merge paths are therefore a procedural
rule: the worker and local merge hook refuse to merge them, but GitHub does not
stop another collaborator with merge access from merging them through the UI
after required statuses pass.

## Local scheduling

Install the reviewed runner commit as a dedicated detached checkout at
`~/.local/share/grenmet-factory/runner`. It needs the existing Node, Codex and
GitHub CLIs; its review scripts use built-in Node modules, so no dependency
installation is needed for the worker. Never run the trusted dispatcher from
an unreviewed PR checkout or automatically pull arbitrary new runner code.

For advisory scheduling, the status App and its key are optional and are not
read. If you separately use legacy merge mode, create a GitHub App for
`barrels-grenada/grenmet` with only **Commit statuses: Read and write**, install it
only on this repository, and generate its private key. Save the key outside the
repository at
`~/.config/grenmet-factory/review-status-app.pem` and restrict it to the owner:

```bash
install -d -m 700 ~/.config/grenmet-factory
chmod 600 ~/.config/grenmet-factory/review-status-app.pem
```

Create `~/.config/grenmet-factory/review-status-app.conf` with the App ID, its
installation ID, and the absolute key path:

```text
GRENMET_REVIEW_STATUS_APP_ID=<app-id>
GRENMET_REVIEW_STATUS_INSTALLATION_ID=<installation-id>
GRENMET_REVIEW_STATUS_APP_PRIVATE_KEY_FILE=/home/<user>/.config/grenmet-factory/review-status-app.pem
```

Set the config file to mode `600`. For legacy merge mode, set both review
status contexts in GitHub's `Protect dev` ruleset to this App's integration ID
and refresh `infra/github/rulesets.json`. The App ID is the integration ID; the
installation ID is only used to mint short-lived status tokens. The worker
verifies the App's slug using its signed App JWT, then matches App-authored
statuses to that bot login. Legacy merge work refuses to proceed until the
snapshot and App ID agree.

The advisory cache is stored at
`<git-common-dir>/agent-review-state/advisory-review-cache.json`, with a private
directory and owner-only file permissions. Keep it with the runner checkout;
deleting it causes completed PR heads to be reviewed again.

Copy `scripts/agents/systemd/grenmet-review.service` and
`scripts/agents/systemd/grenmet-review.timer` to `~/.config/systemd/user/`, then:

```bash
systemctl --user daemon-reload
systemctl --user enable --now grenmet-review.timer
systemctl --user status grenmet-review.timer
journalctl --user -u grenmet-review.service -n 40 --no-pager
```

The timer runs while WSL is available, checks again two minutes after a run
finishes, and does not overlap an active service. There are no automatic repair
loops. Confirm a crashed worker has stopped before releasing a remaining PR
claim or deleting its local worker/review lock. Do not delete another live
runner's lock. Logs and credentials stay on the runner host.

### Updating the runner

The runner at `~/.local/share/grenmet-factory/runner` is a detached checkout of a
reviewed commit and never updates itself. After a merged PR changes
`review-worker.mjs` or its trusted instruction files, the owner moves it forward:

```bash
cd ~/.local/share/grenmet-factory/runner
git fetch origin dev
git checkout --detach <reviewed dev sha>
systemctl --user restart grenmet-review.service
journalctl --user -u grenmet-review.service -n 5 --no-pager
```

Do the same for `~/.local/share/grenmet-factory/audit-runner` after a PR changes
`audit-worker.mjs` or its inputs; its units are `grenmet-audit-daily` and
`grenmet-audit-weekly`, so restart the one you need to check and read its
journal the same way. On 21 Dec #4527 raised the size limit, but the runner was
still on the commit from #3708, so the restart failed until the runner was moved
forward by hand.

## Cloud and trust boundaries

The same dispatcher can run on a separately authenticated, approved cloud
runner and shares the PR claim with local execution. Cloud scheduler setup,
subscription authentication and host availability must be verified before
claiming cloud fallback works. Do not upload a local credential file to create
that fallback. Local scheduling alone does not keep running when the computer
is off.

Legacy merge mode trusts the two review statuses only when GitHub pins them
to the dedicated status App and their creator matches the App's verified bot
login. Keep the App private key on the runner host, outside every worktree. The
status App cannot merge PRs; the worker uses its separate GitHub CLI identity
for PR operations.
Staging and production remain owner-approved.
