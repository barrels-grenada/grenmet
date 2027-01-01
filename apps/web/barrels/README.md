# Barrels Grenada

Static company hub for `https://barrels.gd`, hosted on Cloudflare Pages (project `barrels`).
Its contact and newsletter forms post to the FastAPI API at `api.barrels.gd`.
`www.barrels.gd` redirects permanently to the apex. Application wildcards remain
on DigitalOcean; Elections is its own Cloudflare Pages project.

Build from the repository root: `node apps/web/barrels/build.mjs`.
Test: `node --test apps/web/barrels/site.test.mjs`.

Cloudflare Pages builds from `main` (production) and previews other branches.
Root: `apps/web/barrels`; the build reads the shared CSS token source outside it.
No install command, packages or backend. Use Node 24 for the build. Build output: `dist/`.
`build.mjs` writes `dist/_headers` from the headers in `vercel.json`, so that file
stays and is still the one place to change the Content Security Policy.

The small browser analytics module reuses the shared consent policy and Google
transport; no framework is installed. Assign Barrels its own production GA4
property in the service catalogue and verify provider settings before enabling
collection. Unknown preview origins remain disabled. No remote analytics
script loads until the visitor accepts, and collection stops on withdrawal.

The build writes `tokens.css` from the shared UI root tokens (spacing and the
type scale) followed by the Barrels lane's own colour and type tokens in
`packages/ui/src/styles/barrels.css` (light, and dark by device setting). The logo files are in `brand/`,
Manrope is self-hosted from `fonts/`. Edit the pages, that token file and
`style.css`, not the generated output.
