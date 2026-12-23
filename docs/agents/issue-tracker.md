# Issue tracker: GitHub

**Status:** Active reference  
**Owner:** Barrels Grenada engineering  
**Last updated:** 2026-12-22

Issues and specs for this repo live as GitHub issues in `barrels-grenada/grenmet`. Use the `gh` CLI for all operations. In a cloud session `gh issue` and `gh pr` are blocked: use the `gh api` REST forms in [tool-usage.md](tool-usage.md) → GitHub from a cloud session.

- **Create or comment**: write the body to a file, then `gh issue create --title "..." --body-file <file>` or `gh issue comment <number> --body-file <file>`. One command per call; no heredocs or long inline `--body`.
- **Write the body to last**: describe behaviour, interfaces and checkable acceptance criteria, not line numbers; the code moves while the issue waits. Fields: `.github/ISSUE_TEMPLATE/agent-task.yml`; when it is Ready: [scrum.md](../scrum.md).
- **Read**: `gh issue view <number> --comments`, and fetch the labels too. A bare `#42` may be an issue or a pull request.
- **Labels**, their meanings, who may apply `ready-for-agent` and which pull requests count as external: [triage-labels.md](triage-labels.md). External pull requests are not treated as feature requests.
- **Close**: `gh issue close <number> --comment "Evidence: <run url | sha | endpoint | screenshot>"`; check the evidence in the same session (#2794). A `Fixes #N` in a commit message closes the issue when the commit reaches `dev` (the `close-issues-on-dev` workflow; GitHub alone only closes on `main`).
