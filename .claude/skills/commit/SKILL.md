---
name: commit
description: "Use when a task is ready to land, the user says commit, ship or push it, or a routine reaches its commit gates. Reviews, validates and commits authorized changes, opens the task branch's PR into dev, merges it once CI is green and the review is clean, then sends the owner a phone alert."
allowed-tools: Bash(git *), Bash(pnpm *), Bash(gh *)
---

## Context

Claude Code fills these in; in Codex, run the commands.

- Current git status: !`git status`
- Current diff (staged and unstaged): !`git diff HEAD`
- Recent commits (for style reference): !`git log --oneline -5`

## Your task

1. Analyse the diff and write a conventional commit message:
   - Format: `type(scope): description` — types: feat, fix, chore, refactor, style, docs, test, ci
   - Keep the subject line under 72 characters
   - Add a body if the change is non-obvious (what changed and why, not how)
   - If multiple logical changes exist, note that and suggest splitting

2. Format and lint the files you touched and run the targeted tests of what
   changed (root `AGENTS.md` → Always); GitHub CI on the PR is the full gate.
   Run `pnpm verify:changed` only for work you are not pushing, or with `--full`
   before a risky merge. Review the final diff and resolve failures before
   committing. Then run
   `node scripts/guardrails/risk-tier.mjs --base origin/dev` for the label. Every
   PR gets a fresh-context review first (the `team-roles` skill, `code-reviewer`
   role, plus `security-reviewer`; `docs/scrum.md` → Definition of Done) unless
   it already ran on this diff, and fix or answer each finding. If a gate fails twice
   on the same error, stop and report it (failure budget in `AGENTS.md`).
   For web UI changes in `gms` or `gaa-admin`, also run `pnpm e2e` (a SKIP
   means no dev server is running; say so in the recap). Tests, builds,
   commits and pushes are heavy commands: on the shared machine they run through
   `~/.local/bin/heavy`, within its `HEAVY_SLOTS` limit (the hooks enforce it;
   `docs/agents/tool-usage.md` → Heavy commands).

3. Stage only authorized changes, preserving unrelated staged and unstaged work.
   Commit with the reviewed message. Do not bypass hooks or force-push.

4. Integrate current `origin/dev` into the task branch, validate the combined
   result with the checks above, then push the task branch; never push to `dev`,
   and never force-push. If remote dev advances, integrate and revalidate before
   updating the PR. Unattended scheduled runs (`docs/agents/routines.md`) do the
   same from their `agent/<n>-<slug>` branch. Then, one command per call, with
   long text written to a file first (no heredocs, no long inline `--body`):
   1. If the role that built the change already opened the PR, use that one and
      go to 2; never open a second. Otherwise write the step 7 recap to a file
      with a `## Test plan` section, and open the PR into `dev` with `node scripts/agents/pr-open.mjs --title "<title>"
      --body-file <file>` (`--author codex` for Codex; extra `--label <name>`).
      It sets the computed `risk:*` label, adds `Author:` and the footer, refuses
      an empty test plan and runs `gh pr ready`; `--dry-run` previews. After a dev
      merge, `pr-open.mjs --update <num>` fixes a stale risk label. Never use a
      bare `gh pr create` (cloud: the `gh api` forms below). A default can open the
      PR as a draft, and a draft can never be merged; `gh pr ready <num>` clears it
      (a cloud sandbox cannot, so read
      `gh api repos/barrels-grenada/grenmet/pulls/<num> --jq .draft` there instead and
      treat `true` as merge-blocked under step 6).
   2. Wait for CI: `gh pr checks <num> --watch --fail-fast` until it exits 0 on
      the PR head.
   3. Get the fresh-context review of that head, write it to a file and post it:
      `gh pr comment <num> --body-file <file>`. One comment per reviewer, each
      on its own line: `**Fresh-context review**`, `Reviewer: code-reviewer`,
      `Head: <full head sha>`, the findings, then `Verdict: no blocking
      findings` (`docs/agents/workflow.md` → Review layers). Fix or answer each
      finding. On a standard-risk PR the review also covers migration safety,
      money paths, authorisation, privacy and test gaps (`docs/agents/workflow.md`
      → Review layers). A `risk:high` PR also
      needs a clean `security-reviewer` pass, named in the PR body; a
      cross-family review is advisory and never gates the merge
      (`docs/agents/workflow.md` → Review layers). For a cross-tool review, post the block from
      `pnpm agents:handoff` as a PR comment the same way.
   4. Enforcement files stop after CI and review: the hook refuses an agent
      merge of one outright. An agent-rules file merges once its security line
      is in the body; the hook only checks for the line you write yourself, so
      earning it is a rule you keep, not a mechanism that keeps you.
      Enforcement files (hooks, `.claude/settings.json`,
      `.codex`, Codex rules, `.github`, rulesets, `.husky`, root `package.json`,
      guardrail scripts that are not tests): stop there. Agent-rules files
      (skills, role briefs, `docs/agents`, guardrail tests, the root
      `AGENTS.md`): also run the `security-reviewer` on the head and, once it is
      clean, add this line to the PR body (`gh pr edit <num> --body-file <file>`)
      alone on its line with the full 40-character head sha:
      `Security review: no open findings (<reviewer>, <sha>)`. A new push means
      a new review and a new line. Then continue to step 5 and merge it
      (`docs/agents/workflow.md` → Merging into dev).
   5. Otherwise run the merge gate, alone in its command:
      `node scripts/agents/review-gate.mjs <num>`. It checks CI, the risk
      label, the review records, and the commit trailers, all for the current head
      (`docs/agents/workflow.md` → Review layers). Exit 1: fix or answer
      each FAIL and run it again; a WAIT line means CI is still
      running, so wait, do not fix. Exit 3: owner-merge for an enforcement file, stop as
      in step 4; for an agent-rules file only, the gate still exits 3 until it is
      updated, so check every gate line yourself and merge only when all of them pass: CI green on
      the head, the `Security review` line for this exact head, and each other line the gate prints
      (the risk label, the review records, the commit
      trailers). A FAIL or WAIT on any of them blocks the merge. Exit 2: bad arguments. A
      `risk:high` cross-family FAIL is informational ONLY when the missing cross-family record is the sole gate failure, CI is green on the head, and the PR body has `Security review: no open findings (<reviewer>, <full head sha>)` for this exact head; any other gate failure blocks the merge (the script patch is with the owner).
      Only on exit 0, or with that one informational FAIL, merge it yourself,
      alone in its command:
      `gh pr merge <num> --repo barrels-grenada/grenmet --merge --match-head-commit <full head sha>`.
   6. Send the owner a phone alert: the PR number, title and link. Send one just
      as loudly when the PR is **not** merged — owner-merge, a draft you could
      not clear, a refused or failed merge command, a red check you cannot fix:
      say "not merged", quote the blocker verbatim, and set the step 7 outcome
      to `blocked` or `manual` with that reason. Never end with an open PR
      nobody was told about. For an agent-rules PR send a separate alert that
      lists the files changed. Use `PushNotification` when the session has it.
      The fallback is the `factory-landed` issue, #2663
      (`docs/agents/factory.md` → Follow-ups): without the tool, post the same
      text as a comment on it (`docs/agents/workflow.md` → Merging into dev step 4).

   In a cloud session `gh pr` is blocked: use the `gh api` forms in
   `docs/agents/tool-usage.md` → GitHub from a cloud session (create the PR,
   list the check runs, comment, and merge with
   `gh api -X PUT repos/barrels-grenada/grenmet/pulls/<num>/merge -f sha=<full head sha> -f merge_method=merge`).
   Full rule: `docs/agents/workflow.md` → Merging into dev.

5. Use PRs for `dev → staging → main` promotion, reusing an existing promotion PR.
   Once the PR is merged into `dev`, stop: say what is now waiting on `dev`. The
   staging PR is opened and merged by `promote-staging.yml` at the daily cuts
   (hourly on weekdays; `docs/scrum.md`). Agents never open or merge it by hand
   and do not arm auto-merge; a manual cut happens only when the owner asks
   (`/release`).
   Main merges and production publication or deployment still require separate
   authorization.

   Closing an issue by hand (not the `close-issues-on-dev` bot or a linked
   merged PR): first check the evidence in this session, then write
   `Evidence: <run url | sha | endpoint | screenshot>` in the closing comment.
   A scheduled job counts as fixed only by a run with event `schedule`, not a
   manual dispatch. `node scripts/agents/close-evidence.mjs` flags closes
   without it (`--reopen` reopens them).

6. Run the `file-friction` skill for anything you worked around during this task.

7. End with a recap for the user (and the staging PR body when you promote):
   - **Changed:** one line per commit.
   - **Gates:** each check run and its result.
   - **Landed:** `merged into dev` with the sha, or `PR #<num> open, not merged`
     and the blocker verbatim. An open PR is never left unsaid.
   - **Outcome:** `success`, `flawed` (shipped but needed rework or left known gaps),
     `blocked` (missing credential, service or decision, or a merge you could not
     make) or `manual` (deliberately left for a human, owner-merge included),
     with the reason.
   - **Friction:** issue numbers filed or commented, or `none`.

8. When the work was an agent task, post a run record with
   `node scripts/agents/run-record.mjs --kind run ... --post <issue>`; see
   `docs/agents/run-records.md`.
