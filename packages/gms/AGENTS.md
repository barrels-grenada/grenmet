# @barrelsgd/gms — agent context

GMS client presentation package: GMS logo, `--gm-*` foundation tokens, and GMS components. GMS is a client of Barrels; this is not a Barrels product package.

- Exports: `./components/*` (`logo.tsx`, `logo-marks.tsx`, `alert-card.tsx`, `product-content.tsx`, `event-icon.tsx`: OCHA event icons and their credit line, data from `GET /api/cap/event-icons`, #1308), `./styles/*` (`foundation.css` — canonical `--gm-*` tokens), `./products`, `./nav-sections` (the site navigation, shared so the CMS can read it), `./linkable-pages` (every built page, for pickers and cards) and `./sectors` (the six Plan your week sectors, mirrored in `apps/api/fastapi/src/sectors.py` and parity-tested) and `./link-recognition` (what a pasted GMS address points at). `./weather-types` is the forecast weather-type list (coverage words, SYNOP ww and METAR codes), shared by forecasts and the eRegister and mirrored in `apps/api/fastapi/src/wxproducts/synop_codes.py` (parity-tested). `./warning-levels` is the one public warning-level mapping, shared by the CAP hub and the GMS site. `./components/staff-shell` and `staff-nav` (+ `./staff-nav` types) are the signed-in staff sidebar and header shared by gmsdash and the CAP desk (#4376); apps pass brand text, nav groups and the person, the shell reads only the sidebar cookie.
- Consumers: cap, cms, docs, gaa-admin, gms, gmsdash.
- May depend on `@barrelsgd/ui` / `@barrelsgd/theme`; they must never depend on this package (ADR-0011).
- New or changed `--gm-*` tokens need user approval and land in `src/styles/foundation.css`. Run `pnpm design-system:check` afterwards.
- Logo: render `@barrelsgd/gms/components/logo`; never set `width`/`height`.
