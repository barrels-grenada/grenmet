# Airport services in Operations

**Status:** Active reference  
**Owner:** Barrels Grenada engineering  
**Last updated:** 2026-12-31

`apps/web/ops/src/app/(services)/{bus,janitor,stores}` are the pages of GMS Admin (`/bus`, `/janitor`, `/salesbus`), copied, with `apps/web/ops/src/components/{bus,janitorial,salesbus}`, `apps/web/ops/src/lib/{transport,janitorial,salesbus}` and `apps/web/ops/src/hooks/salesbus`. Design: [docs/design/ops.md](../design/ops.md), "Airport services".

- **Change both or neither:** `apps/web/ops/src/services-copy.test.ts` fails when a page differs from its original, until the originals are removed. One difference is allowed: the inline forms here set `autoComplete="off"` (`INLINE_FORM_COUNTS` in that test).
- **Moving over (#5225):** while the release switch `ops-airport-services` is on, `apps/web/gaa-admin/src/lib/services-moved.ts` sends `/bus`, `/janitor` and `/salesbus` (to `/stores`) here and takes Janitor out of the GMS Admin menu. On at staging; on live the owner switches it on in Admin, Flags, and off again in the same place. A page that is open stays until its next load.
- **Gate:** `apps/web/ops/src/components/services/service-frame.tsx` asks `GET /auth/staff/me`, as GMS Admin does. No organisation is needed. Rights are decided by the API on every call; `apps/web/ops/src/lib/service-rights.ts` only decides which links are shown.
- **Server reads** (`apps/web/ops/src/db/*/queries.ts`) are generated operations with the bearer token of `serviceClient()` (`apps/web/ops/src/lib/server-session.ts`). Never send the API a cookie: it knows only GMS Admin's.
- **Browser calls** go to `/api/v1/[...path]`, which passes on only what `apps/web/ops/src/lib/service-api.ts` lists. A new module or a new address outside the three needs a line there and a test. The whole cleaning specification (`/janitorial/spec`) is not passed on. A write needs the same origin and `x-page-account`, the person who opened the tab (`apps/web/ops/src/lib/page-account.ts`): anybody else's answers 412 and changes nothing. The Bus board names them too when it refreshes itself.
- **Menu:** `apps/web/ops/src/lib/service-rights.ts` offers a service only for a key held for the whole organisation (`all_scope_permission_keys`), because the API opens these pages for no other grant.
- **Page and layout files** (`error.tsx`, `layout.tsx`) are this app's own.

## Tickets

`apps/web/ops/src/app/(services)/tickets` is this app's own, not a copy (#5245). It uses the frame and the menu of the services; the rest is in `apps/web/ops/src/components/tickets` and `apps/web/ops/src/lib/tickets`.

- **Switch:** every page asks `ticketsOn()` first (`TicketFrame`), and so does the menu (`apps/web/ops/src/lib/tickets/menu.ts`). While it is off, no page makes another ticket call.
- **Rights:** no permission key opens it. `GET /staff-tickets/options` answers everybody with an employment record and names their team lists.
- **Forms** are plain forms with `KeptForm`, sent to `/api/tickets/new` and `/api/tickets/[id]/[step]`. A refused one keeps its text, also without scripts. A step carries the `version` the page showed.
- **Words** for kinds, teams and states are in `apps/web/ops/src/lib/tickets/words.ts`. A new kind needs a line there.
