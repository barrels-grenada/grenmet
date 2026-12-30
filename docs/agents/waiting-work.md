# What each piece of work waits for

**Status:** Active reference  
**Owner:** Barrels Grenada engineering  
**Last updated:** 2026-12-28

Read this before you stop on work that waits for somebody.

`node scripts/agents/waiting.mjs` lists the open PRs into dev and the `agent-claimed` issues under who has to act next: the owner, somebody outside, an agent, a review, another change, or checks. It reads that from GitHub each time (conflicts, checks, reviews, the landing gate, the merge queue, and whether a ready PR of ours already contains the branch), so nobody keeps a status by hand. GitHub cannot know why you stopped. When you stop on something it cannot show, say it once: `waiting.mjs set <num> --for owner|agent|outside --reason "<text>" --post`, or `--for dependency --on <num>` for another issue or PR, which settles itself when that one lands. `clear <num> --post` ends it, but GitHub keeps the old text in the comment's history. Without `--post` it only prints. It never replaces another person's reason without `--replace`. It keeps one public comment per number, so no secrets and no detail of an unrepaired security fault. Work under "Nobody has said what it waits for" is the gap to close: ask who holds it, then set a reason or release it. The list reports and never decides: `land.mjs` is still the only way to merge.
