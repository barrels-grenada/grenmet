# GAA corporate site

The website of the Grenada Airports Authority as an institution: who it is, who
leads it, its airports, projects and contact details. Careers, news and tenders
are built and switched off.
The website for passengers is a separate app, `apps/web/mbia`.

```bash
pnpm dev:web:gaa  # http://localhost:3060
pnpm --filter @barrelsgd/web-gaa build  # then `start` serves out/ on the same port
```

Text lives in `content/`. Rules for content and code: [AGENTS.md](./AGENTS.md).
Design: [docs/design/gaa.md](../../../docs/design/gaa.md).

## Build with CMS news

Set `GAA_SHOW_NEWS=true` and `GAA_CMS_URL` to the CMS origin. The production
build reads every page of `/api/public/gaa-news` and publishes that snapshot.
With the address unset, news comes from `content/news/`. With the switch off,
the CMS is never contacted. Editor text is plain Markdown. Covers are copied
to the site with their alt text and credit. Dates are calendar days.

A successful empty feed hides News and all its links. A malformed or unreadable
feed or cover stops the build. A CMS 404 also stops it because an off or unreadable
CMS switch does not establish that the Authority has withdrawn every article.
To intentionally hide the section, turn off `GAA_SHOW_NEWS` and rebuild.

For every feed build, run `pnpm --filter @barrelsgd/web-gaa build` as Pages does.
Trigger a fresh build after editors publish, amend or withdraw news, and when a
scheduled publication or withdrawal takes effect.
Turbo strict mode currently drops the shell's `GAA_CMS_URL`. Adding
`"GAA_CMS_URL",` to the GAA build task's `env` would forward it and hash address
changes. The same origin can return different articles, so a feed build still
needs to run fresh. If a pipeline moves to Turbo, disable caching for the GAA
build task with `"cache": false,` as well.
