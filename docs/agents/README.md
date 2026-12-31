# Agent documentation

**Status:** Active reference  
**Owner:** Barrels Grenada engineering  
**Last updated:** 2026-12-22

Everything agents (Claude Code, Codex and scheduled routines) and the people who
direct them need beyond the root `AGENTS.md`.

| Document | Read it to |
| --- | --- |
| [factory.md](factory.md) | See every layer of the agent factory, how it is measured and scored, and the weekly improvement loop. |
| [workflow.md](workflow.md) | Work in parallel worktrees, integrate and push, check blast radius, hand off, extend hooks. |
| [merge-queue.md](merge-queue.md) | Read what the merge tool and the queue answer, and what to do next. |
| [roles.md](roles.md) | Split work across the planner, architect, engineer, QA and reviewer roles in Claude Code or Codex, and see the automated review and API-break gates. |
| [tool-usage.md](tool-usage.md) | Hand work between tools and keep the session log short. |
| [extended-rules.md](extended-rules.md) | Follow design, branding, telemetry and monitoring rules. |
| [primitives.md](primitives.md) | Reuse shared helpers before writing new ones. |
| [engineering-principles.md](engineering-principles.md) | Choose between options, with the gate behind each principle. |
| [waiting-work.md](waiting-work.md) | See who has to act next on open work, or record why you stopped. |
| [routines.md](routines.md) | Run or edit unattended agent routines and their shared rules. |
| [review-worker.md](review-worker.md) | See what runs on a schedule and where, and run or recover the advisory review worker. |
| [advisory-audit.md](advisory-audit.md) | Read the standing advisory auditor's timers, checks and issue publishing. |
| [code-conventions.md](code-conventions.md) | Follow frontend, backend, error and telemetry conventions. |
| [skill-standard.md](skill-standard.md) | Write or change a skill to the repository standard. |
| [worktree-cleanup.md](worktree-cleanup.md) | Remove finished worktrees safely, and see which cleanup is automatic. |
| [factory-health.md](factory-health.md) | Daily disk cleanup and free-space alert on the factory machines. |
| [landing-switched-off.md](landing-switched-off.md) | Land each part of a feature when it is ready, switched off until the whole works. |
| [where-to-look.md](where-to-look.md) | Find the doc for anything not listed here. |
| [run-records.md](run-records.md) | Record and measure every agent run. |
| [benchmarks/](benchmarks/README.md) | Compare agents on twenty-five fixed tasks, including whether they follow AGENTS.md, and replay merged issues before and after a harness change. |
| [domain.md](domain.md), [issue-tracker.md](issue-tracker.md), [triage-labels.md](triage-labels.md) | Use domain language, the issue tracker and the triage labels. |
