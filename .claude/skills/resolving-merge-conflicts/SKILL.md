---
name: resolving-merge-conflicts
description: "Use when you need to resolve an in-progress git merge/rebase conflict."
---

0. **In this repo, merging `origin/dev` into a task branch:** run `node scripts/agents/merge-dev.mjs` first. It resolves generated-only conflicts (`openapi.json`, `packages/api-client/src/gen/`, `docs/api/routes.md`, `docs/env-reference.md`) by regenerating, and lists any hand-written conflicts left for steps 1-5. Never hand-merge generated files.
   If a conflict in `packages/api-client/src/gen/` (usually `index.ts`) is left, do not edit it: take dev's side, then regenerate with
   `git checkout --theirs packages/api-client/src/gen && pnpm generate:api-client && git add packages/api-client/src/gen`
   (`--theirs` is dev when merging dev into your branch; in a rebase use `--ours`). If `openapi.json` conflicted too, take dev's side
   (`git checkout --theirs apps/api/fastapi/openapi.json`) and regenerate it first (steps in `.claude/skills/api-change/SKILL.md`, step 8),
   then regenerate the client, run `pnpm generate:api-routes`, and finish with `pnpm check:drift` before committing the merge.

1. **See the current state** of the merge/rebase. Check git history, and the conflicting files.

2. **Find the primary sources** for each conflict. Understand deeply why each change was made, and what the original intent was. Read the commit messages, check the PRs, check original issues/tickets.

3. **Resolve each hunk.** Preserve both intents where possible. Where incompatible, pick the one matching the merge's stated goal and note the trade-off. Do **not** invent new behaviour. If preserving both intents requires a product decision, report that conflict; do not invent a resolution or abandon existing work without authorization.

4. Discover the project's **automated checks** and run them — typically typecheck, then tests, then format. Fix anything the merge broke.

5. **Finish the merge/rebase.** Stage only resolved files belonging to this merge/rebase, review the staged diff, and commit. After a stop of `merge-dev.mjs`, run it again instead of committing: it regenerates, then commits. If rebasing, continue the rebase process until all commits are rebased.
