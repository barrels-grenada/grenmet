# docs (`@barrelsgd/web-docs`) — agent context

Port **3002**. Barrels documentation: a static MDX site. It carries Barrels documentation only (#2908): the GAA and GMS documents (hurricane plan, department checklists, staff guides; `Owner: GAA/GMS`) are in `apps/web/gaa-admin/src/content/docs` and served at `gms.barrels.gd/docs` behind sign-in. Do not add GAA/GMS content here. `public/_redirects` sends each old path to `gms.barrels.gd/docs/<path>` (301); `scripts/redirects.test.mjs` checks it against the portal content. The collection is still named `hurricanepages` and the GMS logo and palette remain until the Barrels look is designed.

## Static export (Cloudflare Pages)

`output: "export"` writes `out/`. Cloudflare Pages builds it (`docs/deployment.md`, "Docs (static export)"). No sign-in, no cookies, no route handlers except the prerendered `llms.txt`, no server actions. Headers live in `public/_headers`; `scripts/pages-headers.mjs` adds the Sentry report endpoint after the build, and `scripts/verify-static-export.mjs` fails the build if `out/` is incomplete.

- Build-time values: `NEXT_PUBLIC_*` is read when the site is built. The API origin is chosen in `scripts/static-export.mjs` (`CF_PAGES_BRANCH=main` → production API, every other build → staging API, `NEXT_PUBLIC_API_URL` overrides).
- Feedback posts from the browser straight to FastAPI `/api/v1/feedback` (`src/lib/page-feedback.ts`); the API checks Turnstile.
- `/search` reads `?q=` in the browser (`SearchResults.tsx`, inside Suspense).
- Sign-in was removed for now (owner decision, 30 Nov 2026). Do not add a session or `/auth/*` routes; the `docs` client registration in the auth service is kept but unused here.

## Turbopack

`pnpm dev` runs Turbopack (`next.config.ts`). Do not add `--webpack`.

```bash
pnpm dev    # runs: node scripts/generate-sections.mjs && next dev --turbopack --port 3002
pnpm build  # generate sections, next build (static export), _headers, out/ check
```

## Page feedback

`Feedback.tsx` ("Was this page helpful?") posts `{ pagePath, helpful, turnstileToken }` through `submitPageFeedback` to FastAPI `POST /api/v1/feedback` with site key `docs`. Anonymous: no personal data is sent or stored. Tests: `pnpm --filter @barrelsgd/web-docs test`.

## MDX pipeline — Content Collections

MDX is compiled outside the Turbopack pipeline via `@content-collections/next`. This is how custom remark/rehype/recma plugins (which are functions) can be used with Turbopack — they run in a separate Node.js process, not as loader options.

| File                            | Purpose                                                                                                                                                                                                                                                                                                                                          |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `content-collections.ts`        | Collection definition — schema, plugins, transform                                                                                                                                                                                                                                                                                               |
| `src/content/**/*.mdx`          | All content pages (YAML frontmatter for title/description)                                                                                                                                                                                                                                                                                       |
| `src/app/[[...slug]]/page.tsx`  | Catch-all route — renders any content page. `dynamicParams = false`: only content pages exist, so Next's router answers any other path with the not-found page rendered on the server (404). Rendering unknown paths on demand would call `notFound()` mid-render, and Next 16 then sends an empty error document (`<html id="__next_error__">`) |
| `src/components/MdxContent.tsx` | MDX renderer using `MDXContent` from `@content-collections/mdx/react`                                                                                                                                                                                                                                                                            |
| `src/mdx/search.ts`             | FlexSearch module — imports pre-built `src/data/sections.json`                                                                                                                                                                                                                                                                                   |

Plugins run inside `content-collections.ts` transform:

- remark: `remark-gfm`, `mdx-annotations`, custom `captureH2s` (extracts h2 sections)
- rehype: `mdx-annotations`, custom `rehypeParseCodeBlocks`, `rehypeShikiHighlight`, `rehypeSlugify`
- recma: `mdx-annotations`

Syntax highlighting via Shiki (`shiki@0.14`, old API — matches what `Code.tsx` expects). Do not add Prism or other highlighters. Do not upgrade to Shiki v1 without updating `Code.tsx`.

## MDX component mapping

`MdxContent.tsx` passes all components to `MDXContent`. Do not add bare `import` statements inside `.mdx` files — add the component to `MdxContent.tsx`'s `components` map instead.

Global MDX components (available on every page): `Button`, `Note`, `CodeGroup`, `code`, `pre`, `h2`, `a`, `wrapper`, `Row`, `Col`, `Properties`, `Property`

Page-specific component (also wired in globally): `HeroPattern`

## Search index

`scripts/generate-sections.mjs` scans `src/content/**/*.mdx` and writes `src/data/sections.json` (h1 page titles + h2 section slugs). Runs automatically before `next dev`/`next build`. Re-run manually if content changes during dev:

```bash
node scripts/generate-sections.mjs
```

`src/mdx/search.ts` imports `sections.json` at module load and builds the FlexSearch client-side index. `Search.tsx` lazy-imports it when the search dialog opens.

## Sections / sidebar TOC

`layout.tsx` imports `allHurricanepages` from `content-collections` and builds `allSections: Record<string, Section[]>` from each page's `sections` field (extracted by `captureH2s` during compilation). The sidebar TOC and scroll-spy both depend on h2 IDs — these are generated by `rehypeSlugify` (same slugifier, same order as `captureH2s`).

## Key dependencies (unique to this app)

- `@content-collections/core` + `@content-collections/mdx` + `@content-collections/next` — MDX pipeline
- `mdx-annotations` — `{{ className: 'lead' }}` annotation syntax in MDX
- `@algolia/autocomplete-core` — search autocomplete
- `flexsearch` — client-side full-text search
- `motion` — page transitions and animations (import from `motion/react`)
- `zustand` — state management
- `@tailwindcss/typography` — prose styling for MDX content
- `shiki@0.14` — syntax highlighting (old API)

## Adding content pages

1. Create `src/content/your-slug.mdx` with YAML frontmatter:

   ```yaml
   ---
   title: 'Page Title'
   description: 'Optional description.'
   ---
   ```
2. Add the route to `navigation` in `src/components/Navigation.tsx` if it should appear in the sidebar.
3. Re-run `node scripts/generate-sections.mjs` if dev server is already running.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
- Theme: follows the device (light or dark by `prefers-color-scheme`); check both light and dark before you finish (#2506).
