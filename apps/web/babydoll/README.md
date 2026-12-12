# Babydoll Beauty Bar website

Client website for Babydoll Beauty Bar (lashes, brows and skin, St. George's,
Grenada), built by Barrels Grenada. Next.js App Router, fully static, hosted on
Cloudflare Pages at `https://babydollbeautybar.com`, the client's domain (since 25 Nov 2026),
and `https://babydoll.barrels.gd` (previews; since the cutover of 15 to 16 Nov 2026).

```bash
pnpm dev:web:babydoll                      # http://localhost:3014 (host only)
pnpm --filter @barrelsgd/web-babydoll test
pnpm --filter @barrelsgd/web-babydoll build
```

Content lives in `src/data/site.ts`. Book buttons open the studio's Acuity
scheduling page for now (owner, 4 Dec 2026), not the Barrels bookings site; this
site has no backend.

## Hosting

- Cloudflare Pages: build command and output directory are in
  `docs/operations/vercel-exit-plan.md`; headers and redirects come from
  `public/_headers` and `public/_redirects`. Node 24.
- Domains: `babydollbeautybar.com` (its own Cloudflare zone, the official address in
  `SITE_URL`) and `babydoll.barrels.gd`, an explicit DNS record so it does not fall
  through the DigitalOcean wildcard.
- No environment variables are needed.
