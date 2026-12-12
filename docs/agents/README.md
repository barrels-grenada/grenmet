# Agent documentation

**Status:** Active reference  
**Owner:** Barrels Grenada engineering  
**Last updated:** 2026-10-20

Everything agents (Claude Code, Codex and scheduled routines) and the people who
direct them need beyond the root `AGENTS.md`.

| Document | Read it to |
| --- | --- |
| [factory.md](factory.md) | See every layer of the agent factory, how it is measured and scored, and the weekly improvement loop. |
| [workflow.md](workflow.md) | Work in parallel worktrees, integrate and push, check blast radius, hand off, extend hooks. |
| [roles.md](roles.md) | Split work across the planner, architect, engineer, QA and reviewer roles in Claude Code or Codex, and see the automated review and API-break gates. |
| [tool-usage.md](tool-usage.md) | Hand work between tools and keep the session log short. |
| [extended-rules.md](extended-rules.md) | Follow design, branding, telemetry and monitoring rules. |
| [primitives.md](primitives.md) | Reuse shared helpers before writing new ones. |
| [engineering-principles.md](engineering-principles.md) | Choose between options, with the gate behind each principle. |
| [routines.md](routines.md) | Run or edit unattended agent routines and their shared rules. |
| [run-records.md](run-records.md) | Record and measure every agent run. |
| [benchmarks/](benchmarks/README.md) | Compare agents on twenty-five fixed tasks, including whether they follow AGENTS.md, and replay merged issues before and after a harness change. |
| [journal.md](journal.md) | See what each phase of the factory taught. |
| [domain.md](domain.md), [issue-tracker.md](issue-tracker.md), [triage-labels.md](triage-labels.md) | Use domain language, the issue tracker and the triage labels. |
