# ADR-0084: A separate GitHub identity for agents, so enforcement files need the owner

## Status

Accepted 15 Dec 2026 (refs #3273, #3985). The owner chose **option A, the
GitHub App**. The App `barrels-factory` (ID 6224185) is installed on this
repository only (installation 193044195) with Contents, Pull requests, Issues
and Merge queues write, and Checks, Statuses, Actions and Metadata read; no
Administration, Secrets or Workflows. The agent helper is
`scripts/agents/app-token.mjs` with the wrapper `scripts/agents/gh-as-app`;
`.github/CODEOWNERS` lists every owner-merge path; the `dev` ruleset change
(`require_code_owner_review: true`, owner as the only bypass) is applied by the
owner from `infra/github/rulesets.json`. The text below is the original
analysis, kept as written. Related: [ADR-0041](0041-agent-autonomy.md),
[ADR-0042](0042-agents-merge-into-dev.md).

Amended 24 Dec 2026 (owner decision, [ADR-0042](0042-agents-merge-into-dev.md)): `.github/CODEOWNERS` now names only the locks themselves, including the two files that choose the agents' identity (`gh-as-app`, `app-token.mjs`), and three lists the owner keeps. The ruleset is unchanged; GitHub asks for the owner's review only on those paths.

## Context

Agents open pull requests and merge them into `dev` under the owner's own
GitHub account. GitHub cannot tell the owner from the agent, so it cannot make
the owner review the agent's work: you cannot approve your own pull request.

[ADR-0042](0042-agents-merge-into-dev.md) says the owner alone merges
enforcement files: hooks, `.claude/settings*`, `.codex`, `.github`,
`infra/github`, `.husky`, `scripts/agents`, `scripts/ci`, the guardrail scripts,
`pnpm-lock.yaml` and the root `package.json` (the exact list is
`OWNER_ONLY_PATHS` in `.claude/hooks/block-dangerous-git.mjs`;
`scripts/agents/review-gate.mjs` reads the same list and answers OWNER-MERGE).

Today that rule is held by one thing: the local hook, which refuses
`gh pr merge` on such a PR. It runs on the agent's own machine, under the
agent's own session. Codex hooks fail open: if a hook crashes or times out the
tool call goes ahead, and Codex switches a hook off when its file changes until
the owner re-approves it (#3287). `protect-files.mjs` stops edits to hooks in
Claude Code, but nothing on GitHub stops the merge. `.github/CODEOWNERS`
already names the owner for some paths, and `infra/github/rulesets.json` sets
`require_code_owner_review: false` with `bypass_actors: []`, so GitHub asks for
review and then does not enforce it.

One more fact matters. Whoever holds a token that can merge also holds a token
that can do everything the owner's account can do on this repository. Any fix
that leaves the owner's token in an agent's shell fixes nothing.

## Evidence

- **Facts:**
  - The repository belongs to the organisation `barrels-grenada` and is
    public (`gh api`, 10 Dec 2026). High.
  - The `dev` ruleset has no bypass actors and no review count, and the
    merge limit lives in the hook and the gate (read in this session). High.
  - `gh api orgs/barrels-grenada` reported the plan `enterprise` with one
    seat filled on 10 Dec 2026. High that the API said so.
  - Runner limits already cap the factory (#3141), and Codex hooks fail
    open (#3287). High (issue text).
- **Interpretation:**
  - The organisation is on GitHub Enterprise Cloud now, so no move to Team is
    assumed. Medium; the API field is the only source.
  - Push rulesets (option C) and code-owner review in rulesets are paid-plan
    features, likely available on Enterprise Cloud for this repository. Low;
    not checked against GitHub's documentation or by creating a ruleset.
    Best practice, not a measurement.
  - An agent token separate from the owner's is the only way GitHub can tell
    agent from owner. Medium (heuristic).
- **Uncertainty:**
  - Whether the Enterprise plan is a trial, and its end date: **not
    verified**; the owner should read the billing page.
  - Prices and the exact feature list per plan: **not verified**.

## Options considered

All four compared on the same questions. Cost figures say "not verified" where
I could not confirm them today.

### A. A GitHub App ("barrels-factory") as the agent identity

**Setup (owner, about an hour):**

1. Check the organisation plan on the billing page (see Evidence).
2. Create a GitHub App owned by the organisation. Permissions: Contents
   write, Pull requests write, Issues write, Checks and Statuses read,
   Metadata read. No Administration, no Workflows, no Secrets. Install it on
   this repository only.
3. Generate the private key. Store it on the PC outside the repository and
   outside every agent's working directory, file mode 600. Never in `.env`.
4. Add a small helper in `scripts/agents/` (an owner-merge file) that signs a
   short job token from the key and prints an installation token. The token
   lasts one hour and is limited to this repository.
5. Add the enforcement-path lines to `.github/CODEOWNERS` (today it has only
   `/.github/` among these paths), naming the owner. The owner is a personal
   account, not an organisation team, so a team-based review route is not
   available. Set `require_code_owner_review: true` on the `dev` ruleset (an
   owner-merge change to `infra/github/rulesets.json`, then
   `github-rulesets.mjs --snapshot`).
6. Remove the owner's own `gh auth` login and any personal token from every
   agent shell, hook environment and routine.

**Cost:** the App itself is free. The organisation is already on a paid plan
(see Evidence); the App takes no seat. The work is the owner's hour and one helper script.

**Merge speed:** no change for ordinary PRs. Minting a token adds about a
second per session. A PR on an enforcement path waits for the owner, as it does
today, but now GitHub enforces it and the PR shows a clear "review required".

**How Claude and Codex authenticate:** both call the helper to get a token and
export it as `GH_TOKEN` for `gh` and `git push` over HTTPS. Claude Code: a
session-start step; Codex: the same call in its setup script. Neither sees the
private key if the helper runs as a command the agent may call but cannot read
(see failure modes).

**Failure modes:**

- *Lost or leaked token:* it expires within an hour and is limited to this
  repository. Revoke by suspending the installation.
- *Lost or leaked private key:* worse. Whoever holds it can mint tokens until
  the owner deletes the key in the App settings and generates a new one. An
  agent that can read the key file can mint tokens, so keep the file readable
  only by the owner's login and the helper, not by the agent's sandbox. This
  is a real weakness on a shared PC; the hook stays as the first layer.
- *App suspended or uninstalled* (by GitHub, by the owner, or by a billing
  lapse): agents lose push and merge rights at once. Work stops safely;
  nothing escapes. The owner can still merge by hand. Recovery is
  re-installing the App.
- *Bypass:* give the App no bypass role in the ruleset. The remaining bypass
  is the owner's own admin right, used by hand, which is the intended
  emergency path. A bug in the helper that falls back to the owner's login
  would silently undo everything, so the helper must fail closed.

### B. A machine user account with a personal access token

**Setup:** create a second GitHub account for the agents (GitHub allows one
machine account per person), invite it to the organisation as a member with
Write on this repository, create a fine-grained token limited to this
repository with Contents, Pull requests and Issues write, and do steps 5 and
6 above. Store the token in a secret store, not in the repo.

**Cost:** one more paid seat (per-seat price, not verified) plus the token
renewal chore. The token lives up to a year.

**Merge speed:** the same as A. No per-session minting is needed.

**Claude and Codex:** both read the one token from the environment as
`GH_TOKEN`. Simplest to wire up.

**Failure modes:**

- *Lost or leaked token:* valid for months, and the account may be a member
  of other things. The owner revokes it in the account settings; until then
  anything with the token can push and open PRs on the repository.
- *Account suspended:* GitHub may suspend a machine account that breaks its
  terms or looks automated; the factory stops until the owner appeals. The
  account also depends on one login and on two-factor recovery codes.
- *Bypass:* the same as A. A machine user is a person-shaped account with a
  long-lived credential, which is the main reason A is better.

### C. A push ruleset limiting those file paths, owner as the only bypass

**Setup:** in the repository ruleset settings, create a push ruleset with a
file path restriction listing the enforcement paths, with the owner as the
only bypass actor. Agents would still push under the owner's account, so the
owner would need a second login for agents anyway (A or B).

**Availability:** push rulesets with file path restrictions are a paid-plan
feature. On Enterprise Cloud I expect them to be available for this
repository, but that is **not verified**: the owner should open the ruleset
page and see whether "Push rulesets" appears. If the organisation falls back
to Free (see the plan lapse risk below), I do not expect them on
a public repository.

**Cost:** if offered, no extra cost beyond the plan.

**Merge speed:** the same as today for ordinary PRs. A push that touches a
restricted path is rejected at push time, which is earlier than a review
block, but it also blocks the owner's own agent-assisted pushes unless the
owner is the bypass actor, and the agent is the owner.

**Claude and Codex:** unchanged. Both still use the owner's login, so the
ruleset cannot tell them apart from the owner. That defeats the purpose: if
the owner is the only bypass and the agents are the owner, agents bypass.

**Failure modes:** *bypass* is the central one, as above. It also protects only
pushes, not merges of an existing branch, and leaves `gh pr merge` untouched.
Useful only as an extra layer on top of A.

### D. Status quo: the hook only

**Setup:** none.

**Cost:** nothing.

**Merge speed:** fastest; no review wait.

**Claude and Codex:** both use the owner's login. Claude is covered by the
hook; Codex by the hook, with the fail-open caveat (#3287).

**Failure modes:** a hook that crashes, is edited, or is switched off for
Codex lets an enforcement-file merge go through. The protection and the thing
protected sit in the same session, which is the gap the review called out. A
lost token is also a lost owner identity.

## Recommendation

**Option A, with option C added later only if GitHub offers it for this
repository.** A GitHub App gives agents an identity of their own, short-lived
tokens limited to this repository, no seat, and a place for GitHub itself to
enforce code-owner review. B does the same job with a long-lived credential and
a seat, so it is the fallback if the App flow proves too fiddly. D is not
acceptable as the end state. C alone does not help, because the agents are
still the owner.

Be clear about what A does not do. It does not stop an agent that can read the
App's private key, and it does not stop a human owner who merges something
unread. It moves the check from the agent's own machine to GitHub, which an
agent cannot edit, and it keeps the hook as the second layer.

## Decision (proposed)

1. **Prerequisite.** The owner confirms the plan on the billing page and
   whether it is a trial, and writes the answer under Open items.
2. **Identity.** Create the App `barrels-factory`, installed on this
   repository only, with the permissions listed under A and no bypass role.
3. **CODEOWNERS.** One block naming the owner on the enforcement paths, copied
   from `OWNER_ONLY_PATHS`, with a guardrail test that fails when the two lists
   differ. The existing lines for auth, payments and Alembic stay as review
   routing; the owner decides separately whether they also become blocking,
   because that would stop agent merges of `risk:high` PRs in those areas.
4. **Ruleset.** `dev` sets `require_code_owner_review: true`. Agents never
   hold an admin or bypass role.
5. **Hook stays.** `block-dangerous-git.mjs` remains as the first layer and as
   the message agents see; GitHub is the one that cannot be skipped.

## Phased rollout

| Phase | When | Work | Done when |
| --- | --- | --- | --- |
| 0 | Before Sprint 3 | Owner reads the plan on the billing page: trial or paid, end date | Plan and any trial end date written down |
| 1 | Sprint 3, first half | Owner creates the App and key; helper script lands (owner-merge); one docs-only PR opened and merged as the App | A PR shows the App as author and merges |
| 2 | Sprint 3, second half | CODEOWNERS block and the `dev` ruleset in evaluate mode (if the plan offers it), watching which agent PRs it would have blocked | Two days of runs with no false blocks |
| 3 | Sprint 4 | Switch the ruleset to active. Move Claude, Codex and the routines to the App token. Remove the owner's login and tokens from agent shells | An agent PR on `.github/` shows "review required" and cannot merge |
| 4 | Two weeks after phase 3 | Review: counts of blocks, wait times, any near miss. Decide on a push ruleset (C) if offered | Written in this ADR |

## Risk: the Enterprise trial lapses

If the plan is a trial and it ends, the organisation falls back to Free (not
verified; the owner should confirm what GitHub does at the end). What I expect
to still work on a public repository on Free: branch rulesets with required
status checks, required pull requests, a CODEOWNERS file, and GitHub Apps with
installation tokens. What I expect to stop or change: push rulesets (option C),
and possibly required code-owner review and some ruleset settings, which are
paid features on private repositories and may or may not apply to public ones.
**Not verified**; check against GitHub's plan comparison.

Option A does not depend on the plan. A GitHub App and its short-lived tokens
are free on every plan, and the separate identity alone means the owner can
review and merge enforcement PRs by hand and the owner's login is no longer in
the agents' shells. What the plan decides is only whether GitHub itself blocks
the merge (code-owner review) or the hook and the review gate still do. So
phases 1 and 3 hold on any plan; phase 2 and the blocking ruleset are the only
parts that need the paid features. Option B shares that property; C does not.

## Consequences

- Enforcement files are protected by something an agent cannot edit.
- PRs show who made them (the App) and who approved them (the owner).
- Setup is a one-off owner hour, plus one helper script that must fail closed.
- Two more things to guard: the private key, and the helper.
- If the App is suspended, agents stop; the owner keeps working by hand.

## Open items

- Whether the Enterprise plan is a trial, and when it ends (see Evidence).
- Prices (not verified).
- Whether push rulesets exist for this repository (option C).
- Whether evaluate mode for rulesets is available on the plan the organisation
  ends up on.
- Whether the auth, payments and Alembic CODEOWNERS lines become blocking.
- Where the private key lives so that agents cannot read it.

## Rollback

Set `require_code_owner_review` back to false (owner-merge ruleset change),
suspend the App, and put the owner's login back in the agent shells. The hook
keeps working throughout.
