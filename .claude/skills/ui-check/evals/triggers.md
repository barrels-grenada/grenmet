# ui-check trigger cases

Checked by hand in fresh Claude Code and Codex sessions; see docs/agents/skill-standard.md → Testing.

## Should trigger

- Make this component match the screenshot I pasted.
- Here's the Claude Design canvas for the alert card; implement it.
- Compare the roster header to this mock and fix the differences.
- Critique the GMS forecast page; it looks off and I don't know why.
- Is this page well designed? (no reference: runs critique.md)
- Critique apps/web/mbia/src/app/page.tsx against the Refactoring UI ladder.

## Should not trigger

- Explain the Refactoring UI spacing rules (that is the refactoring-ui reference).

## Expected behaviour

With a reference: gathers the reference, file and viewport, maps intent onto tokens, lists discrepancies before editing, applies token-legal changes, runs pnpm design-system:check, renders with pnpm ui:screenshots, has a fresh subagent critique the PNGs, and repairs at most two rounds per finding. Without a reference: follows critique.md and returns a ranked, token-legal fix list without editing.
