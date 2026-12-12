# docs (`@barrelsgd/web-docs`)

Hurricane preparedness documentation site for GMS. Port **3002**. No database. A static export: `pnpm build`, then `pnpm start` serves `out/` on port 3002 (`next start` does not work with `output: "export"`).

MDX content site with in-browser search (Algolia Autocomplete UI), Shiki syntax highlighting, and Turbopack. No sign-in (removed 30 Nov 2026); page feedback posts to FastAPI.

See [AGENTS.md](./AGENTS.md) for the MDX pipeline, content collections, and search index conventions.
See [docs/web/development.md](../../../docs/web/development.md) for startup commands.
