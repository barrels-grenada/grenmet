# Operations app reference

**Status:** Active reference  
**Owner:** Barrels  
**Last updated:** 2026-12-29

How the airport screens and request inbox of `apps/web/ops` work, moved out of its `AGENTS.md` so agents load
them only when they work on that screen. The AGENTS.md keeps the rules. Paths without a
folder are files in `apps/web/ops/`. Keep this file current in the change that alters the
behaviour.

## Airport screens

- Safety (#1873, module `cases`, programme `safety`): `/<org>/safety`, `/safety/new` (`?incident=<id>`) and `/safety/<programme>/<id>`. Pages read through `src/lib/safety/load.ts`; `hasSafety` decides menu, Now card and incident section. New reports post to `/api/org/<org>/safety/new` through its own handler. Changes to existing reports use `CHANGES` in `src/lib/safety/changes.ts` and post to `/api/org/<org>/safety/<programme>/<id>/<change>`. `SafetyForm` sends `seen` (`seenPrint`, one part of the issue, so two people can write different parts): the server reads the issue again, compares that part and sends the fresh `updated_at` as `expected_updated_at`. When the part changed, nothing is written; a form with text gets `again` (what it says now, `standing.ts`), a decision must be read anew. A new change needs its row, its `seen` part and a refusal sentence in `refusals.ts`; never show FastAPI's own sentence. No issue text in an address, browser title, cookie or log. Buttons follow `Rights` (`GET /me`), `can_verify` and `can_decide`; order, filters, lateness and "what waits for me" come from FastAPI, never from date arithmetic here.
- Vehicles and keys (#1873, module `fleet`): `/<org>/vehicles` (`?q=`, `/new`, `/faults`, `/<id>`, `/<id>/check`, `/<id>/edit`) and `/<org>/keys` (`?q=&show=`, `/new`, `/<id>`). Reads in `src/lib/fleet/data.ts`, writes in `steps.ts`, keys in `keys.ts`, forms in `inputs.ts` and `key-inputs.ts`, form pages and notice codes in `pages.ts`. Every step is one row of `STEPS` in the `[id]/[step]/route.ts` of its part (`src/lib/step-route.ts`). Never put what a key opens in an address or a title. The form's `request` is the API's `client_key`; the server sets `client_time`, so a repeat after a lost answer is told it was saved. Buttons follow `rightsOf` (`GET /fleet/org/me`), which also decides the menu item (`src/lib/field-menu.ts`).
- Passes (#1888, module `passes`): `/<org>/passes` (`?show=`, `/apply?about=&for=`, `/<id>`, `/<id>/correct`, `/visitors`, `/settings`). Reads in `src/lib/passes/data.ts`, writes in `steps.ts`, forms in `inputs.ts`, form pages and notice codes in `pages.ts`, steps in `[id]/[step]/route.ts`. A card number or a name is never in an address or a title: `check` and `find` are questions by post (`question.ts`, `components/passes/ask.tsx`), and the answer needs scripts. Applications and visitor issues carry a request ID. Corrections send the application version.
- Tenants (#1898, module `tenancies`): `/<org>/tenancies` (`?show=&q=`, `/new?after=`, `/<id>`, `/<id>/check`, `/units`, `/companies`, `/companies/<id>`, `/lists`). Reads in `src/lib/tenancies/data.ts`, writes in `registers.ts` and `steps.ts`, forms in `inputs.ts`, form pages and notice codes in `pages.ts`; steps on a tenancy in `[id]/[step]/route.ts`, units, companies, contacts, lists and drafts in `register/[step]/route.ts`. No role holds everything: a loader asks only for the parts in `can`. A unit or company goes to FastAPI whole, so an edit reads it again by ID and puts only the changed fields on top. The company contacts page also reads its company by ID.
- Edit forms of vehicles, keys, units, companies and pass levels send `shown.<field>` beside each field (`changesOf` in `src/lib/fleet/inputs.ts`): FastAPI gets the changes and, in `seen` or `replaces`, what the page showed, and refuses a field that changed since. A new edit form does the same, or sends a revision.
- Budget requests (#1894, module `stores`): `/<org>/budget` (`?show=`, `/new`, `/<id>`, `/<id>/edit`, `/deputy`). Calls in `src/lib/budget/data.ts`, forms in `inputs.ts`, form pages and notice codes in `pages.ts`; steps in `[id]/[step]/route.ts`. The stores follow the employment record, not the address: every call goes through `budgetAccess`, which refuses the page of another organisation. Buttons follow the `can_*` flags of the request; a decision sends the `step` and `round` that was read. Deputy appointments send the appointment's `state_key` with `replaces`. Amounts are typed text turned into cents without fractions.
- Inspection setup sends the form's request ID as the idempotency key for new checklists and plans. A plan change, pause or resume sends the plan's `state_key`. Finding check buttons follow `can_solve` and `can_mark_not_solved` from FastAPI.

## Request inbox

The [Ops design](../design/ops.md#screens) describes the inbox, found items and settings.

- Reads are in `src/lib/requests/load.ts` and `found.ts`. Every step on a request is one
  row of `changeRequestSchema` (`inputs.ts`), sent by `change.ts`. Every code of FastAPI
  has its words in `words.ts`, where a missing one fails the type check.
- The menu and Now card show Requests only when FastAPI lets the person read the inbox
  (`requests.requests.read`, checked by `hasRequests` in `src/lib/menu.ts`). The wall
  omits the inbox.
- Validation refusals answer 422. A result of kind `failed` from an API refusal
  needs `refused: true` (`actions.ts`) so monitoring counts only faults as 502s.
- A page offers only the `steps` FastAPI returns (`can_add`, `can_change` likewise).
- Every form carries `writer` and is refused without it. One that decides or mails also
  carries `seen` (the length of the history).
  When somebody else did something since, nothing is sent and the text stays. One's own
  steps do not count. `items` does the same for its found items, and the forms of an item
  carry the match that was shown. FastAPI compares them under its lock, so two people
  who press in the same second cannot both go through. The settings
  and the edit of an item are compared there with what was shown as well.
- FastAPI leaves passenger assistance out for a person who may not read it. Never say
  here how many are left out.
- No name or text of a request in an address, browser title, cookie or log.
- The pages read on the server for each request and keep no client cache, so one
  organisation's requests cannot show in another.
- An item is matched only with `?request=<id>`, on the way from a lost property request.
- Saving the settings opens and closes the public forms: opening one needs `staffed`.
- New notes and found items carry a request key and the time the form opened.
  Both expire after 24 hours. Keep the typed text and ask the writer to check the
  history or the found items list before using a fresh form.
- Found item links carry only a validated originating request ID through sign-in.
  The page path identifies its one-time notice cookie.
