# land trigger cases

Checked by hand in fresh Claude Code and Codex sessions; see docs/agents/skill-standard.md → Testing.

## Should trigger

- Is PR 2674 ready to merge?
- What is #2707 waiting on?
- Land 2702 into dev once it is green.
- Check the checks, review line and inline review comments on PR 2664.
- The security review of PR 2674 came back clean on head 5e6868f…; write the review line (attest.md).
- land says the Security review line on #2664 is stale. Fix it (attest.md).
- Run the pre-merge checks on this branch; is it ready to merge? (pre-merge.md)

## Should not trigger

- Merge the staging PR into main.
- Run a security review of PR 2674 (that is a reviewer role, not land).

## Expected behaviour

Runs `node scripts/agents/land.mjs <pr> --gate` and reports the verdict line and the `Gate:` line. Reads the inline comments before `--merge`, which runs the review gate itself and refuses when it fails. Stops on `OWNER-MERGE`, waits on `WAIT`, and never merges by a hand-typed `gh pr merge`.

For the attest mode: confirms a clean review of the exact head exists, runs `node scripts/agents/attest.mjs <pr> --reviewer <name> --reviewed-head <sha>` (dry run first) and reports the `WROTE` or `REFUSED` line; never writes a line for a head nobody reviewed. For the pre-merge mode: runs every check read-only, prints the status table with exact fix commands and edits nothing unless landing your own branch.
