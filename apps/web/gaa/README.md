# GAA corporate site

The website of the Grenada Airports Authority as an institution: who it is, who
leads it, its airports, projects, news and contact details. Careers and tenders
are built and switched off.
The website for passengers is a separate app, `apps/web/mbia`.

```bash
pnpm dev:web:gaa  # http://localhost:3060
pnpm --filter @barrelsgd/web-gaa build  # then `start` serves out/ on the same port
```

Text lives in `content/`. Rules for content and code: [AGENTS.md](./AGENTS.md).
Design: [docs/design/gaa.md](../../../docs/design/gaa.md).
