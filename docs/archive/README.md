# Archived documents

Historical records kept for reference: finished handoffs, superseded plans, past
audits and reviews. They describe the repository as it was on their date, not as
it is now, and are not maintained.

When archiving a document:

1. Move it here with `git mv`, keeping its file name; mirror its old folder when
   names would clash (for example `docs/archive/operations/`).
2. Add one line under its title: `> Archived <YYYY-MM-DD>: <why>; current source: <link or "none">.`
   and set its header to `**Status:** Archived` (Owner and Last updated stay).
3. Fix the moved document's own relative links: it now sits one or more folders
   deeper, and `scripts/docs/check-links.mjs` still checks it.
4. Point inbound links at the current source, or at the archived copy when the
   history is what the reader needs.

Business strategy, pricing and the non-engineering roadmap are not archived
here: they move out of the repository (root `AGENTS.md`).

Current documentation starts at [technical-overview.md](../technical-overview.md).
