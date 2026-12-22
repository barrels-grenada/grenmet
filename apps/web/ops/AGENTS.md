# ops (`@barrelsgd/web-ops`) — agent context

Last verified against the code: 2026-12-21.

Port **3044** (`docs/ports.md`), future host `ops.barrels.gd/<org>` (GAA at `/gaa`); health `/api/health`. The operations picture desk (ADR-0079 decision 4, #3783, parent #1887): a wide-screen Now view of one organisation, read-only except two quick forms (#3784): add an ops log entry, report and open an incident. Lane spec: `docs/design/ops.md`. Backend: `apps/api/fastapi/src/opspicture/AGENTS.md`. Staging Worker `ops-web-staging` is live behind Access; production go-live planned 23 Dec 2026 (#4265, `docs/operations/ops-on-workers.md`). No compose service or Dockerfile (Worker only).

## Boundary

- The picture is read only. The only writes are the two Now-view forms, posted to `/api/org/<org>/log-entry` and `/api/org/<org>/incident` (`src/lib/action-route.ts`: same origin, signed in, Zod-validated; JSON answers JSON, a plain form post redirects back and sets a 20 s `ops_flash` cookie of fixed `result.form` codes, so it works with scripts off and a crafted link cannot show a notice; bodies over 64 KB are refused with 413: `Content-Length` first, then a byte counter on the stream that cancels at the cap; and because `proxy.ts` makes Next buffer bodies before the handler runs, `next.config.ts` sets `experimental.proxyClientMaxBodySize` to 65 KB instead of the 10 MB default, #4148 (past the limit Next drops the chunk that crosses it, so a chunked body over the cap with no `Content-Length` can reach the handler cut short instead of getting a 413; memory stays bounded, so this is not a security issue); `src/lib/inputs.test.ts` keeps the two in step). They call `opslog`/`incidents` through `src/lib/actions.ts` (first open log; draft then `open`); FastAPI decides permission (`opslog.entries.write`, `incidents.incidents.write`) and a refusal shows as such. No cross-module import: the picture comes from `GET /opspicture/org/picture` (organisation from `X-Barrels-Organisation`; `src/lib/api.ts` sets the header itself because `authApiFetch` cannot). Backend logic stays in FastAPI; this app validates, proxies and renders, parsing with Zod schemas from `@barrelsgd/api-client`.
- Incident screens (#1887, slice 5): `/<org>/incidents` lists incidents (`?status=open|draft|closed`, open by default) and `/<org>/incidents/<id>` shows one with its checklist and timeline. Server-rendered, plain forms (work with scripts off) post to `/api/org/<org>/incidents/<id>/action` (record a timeline action, `incidents.incidents.write`) and `/close` (`incidents.incidents.close`; FastAPI's 409 for an open required check shows as a `conflict` notice). Same `handleAction` guards and flash cookie, scoped to the incident page path; only an `open` incident offers the forms.
- Ops log screens (#1887, slice 4): `/<org>/log` lists one log's entries (`?log=<id>&date=YYYY-MM-DD&q=`; the day is a Grenada day, UTC-4, today by default; an unknown log id falls back to the first open log) and `/<org>/log/entries/<id>` shows an entry with its updates and an "Add an update" form posting to `/api/org/<org>/log/entries/<id>/comment` (`opslog.entries.write`; a locked log is refused by FastAPI). Plain GET and POST forms, so they work with scripts off. Private entries appear only if FastAPI returns them (`opslog.entries.private`); the wall never links here.
- Shift handover (#1875): `/<org>/log/handovers` (make one for a log; `?log=&page=`, archived logs read only) and `/<org>/log/handovers/<id>` (read, acknowledge, withdraw your own, PDF); an entry page marks or closes an open item. Plain forms post to `/api/org/<org>/log/<logId>/handovers` (never a folder named `logs/`: `.gitignore` drops it), `/handovers/<id>/acknowledge`, `/handovers/<id>/take-back` and `/log/entries/<id>/follow-up`; `/handovers/<id>/pdf` proxies the API's PDF. A refused hand-over keeps `from`, `to`, `note` and the API's reason in httpOnly `ops_draft*` cookies on the page's path, shown only to the person who typed them and cleared by sign-out (`src/lib/draft.ts`: `__Secure-` names when deployed, reasons from a fixed list). The refusal is announced once: `proxy.ts` expires the flash cookie as the page is served. Logic in `src/lib/handover.ts`; times are entered and shown as Grenada time.
- Wall-screen mode (#3785): `/<org>?wall=1`, large type, no forms or chrome, Escape exits, wake lock where supported. Runbook and the 12-point checklist: `docs/operations/ops-runbook.md`.
- Every page needs a Barrels account: no guest path. `src/proxy.ts` sends a missing cookie to `/signin`; the polling route answers 401 instead of redirecting.
- `/` lists the person's organisations (`/organisations/mine`; one organisation redirects to its page). `/<org>` is the Now view; `<org>` is the organisation slug, and a slug the person does not belong to is a plain 404 (never confirms it exists). `/api/picture/<org>` is the same read for the 15 s poll (`POLL_MS` in `src/components/now-view.tsx`, half the 30 s acceptance); a failed poll keeps the last picture and says so.
- Active met warnings (section `aviationmet`) are the banner; other sections are cards: incidents as linked cards with the severity written out, the ops log as a timeline (desk view only; the wall keeps plain lists and no links, #4448). Flights are left out: no data source. A section the organisation has not switched on says "Not switched on", never "empty".

## Shell (ADR-0068)

Every page except the wall screen draws `AdminShell` from `@barrelsgd/admin-kit` through `src/components/shell.tsx` (`Shell`; `opsNavigation(org)` builds and filters the sidebar: the organisation list at `/`, Now, Incidents and Ops log inside an organisation). The root layout mounts `ThemeBootScript` and `PreferencesStoreProvider` from `@barrelsgd/theme`; the kit draws the skip link, so the wall frame draws its own. Never fork the shell: the owner improves it in the kit. Palette stays the GMS one (`docs/design/ops.md`).

## Auth (ADR-0016/0017)

- Registry key `ops` in `apps/api/fastapi/src/auth/apps.py`: **staff scope**, on purpose. The org routes this app reads refuse an app-scoped token (only Events is admitted, `organisations/dependencies.py`), so there is no `app.ops.access` key or `ops-member` role: access is decided by the organisation (membership, `opspicture` entitlement, `opspicture.read`), re-checked by FastAPI on every call. Adding a self-service key would need the org dependency to admit an `ops` token first.
- Flow: `/signin` -> `/auth/start` -> auth.barrels.gd -> `/auth/callback` (redeems the code with `OPS_SSO_CLIENT_SECRET`; without it the callback returns 503). Session cookie `ops_session`, host-only. `src/lib/session.ts` exchanges it for the access token on every request.

## Env and tests

Typed env in `src/lib/env.ts` (`docs/env.md`). A per-request nonce CSP is set in `proxy.ts` (`ops` is in `NONCE_APPS`; Report-Only until a clean report window, reports go to `/csp-report`). Tests run in jsdom with fixed values from `vitest.config.ts`. `pnpm --filter @barrelsgd/web-ops test | type-check | build`. Not yet: Sentry, e2e journeys (Worker only, no Docker).

## Cloudflare Workers (slice O1 of #4265)

`wrangler.jsonc` and `open-next.config.ts` build a Worker (`pnpm --filter @barrelsgd/web-ops build:cf`, `preview:cf` on port 3044). Workers `ops-web` and `ops-web-staging`; R2 cache buckets `ops-web-opennext-cache` and `ops-web-staging-opennext-cache`. Observability is off: the sign-in callback URL carries a one-use code. `public/_headers` carries the baseline security headers for static files, and `src/static-headers.test.ts` keeps it equal to `baselineSecurityHeaders()`. The nonce CSP is set per request by `proxy.ts`, so it runs on workerd as it does on Node; the proxy also turns off Cloudflare's HTML rewrites (`noTransformCacheControl`). Runbook and owner steps: `docs/operations/ops-on-workers.md`. Detect Workers with `isCloudflareWorker()`-style checks only if needed; `BARRELS_RUNTIME=workers` is set in `wrangler.jsonc`. `.github/workflows/deploy-ops-workers.yml` deploys it (staging on push, production on release). Server code must not use Node APIs workerd lacks.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
