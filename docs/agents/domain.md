# Domain Docs

**Status:** Active reference  
**Owner:** Barrels Grenada engineering  
**Last updated:** 2026-12-22

One glossary serves the whole monorepo.

## Before exploring, read these

- **`CONTEXT.md`** at the repo root: the project's glossary and domain overview.
- **`docs/adr/`**: the decisions that touch the area you are about to work in
  (index: `docs/adr/README.md`).

## Use the glossary's vocabulary

When your output names a domain concept (an issue title, a refactor proposal, a
hypothesis, a test name), use the term as `CONTEXT.md` defines it, not a synonym
it avoids. If the concept is missing, either the project does not use that
language (reconsider) or there is a real gap: the `/domain-modeling` skill adds
terms and decisions as they are resolved.

## Flag ADR conflicts

If your output contradicts an existing ADR, say so instead of silently
overriding it:

> _Contradicts ADR-0007 (CAP warning lifecycle), but worth reopening because…_
