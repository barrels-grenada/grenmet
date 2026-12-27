# Landing unfinished work switched off

**Status:** Active reference  
**Owner:** Barrels Grenada engineering  
**Last updated:** 2026-12-24

A part of a feature lands in `dev` as soon as it is reviewed and green. It does not wait
for the other parts: a release switch keeps it off until the whole works.

## Which switch

| Question | Use |
| --- | --- |
| Is it finished? | A **release switch**: `apps/api/fastapi/src/feature_flags/releases.py`. Temporary |
| Which organisation has the product? | An entitlement (`src/organisations/entitlements.py`). Stays |
| Does the customer want this part open? | A setting in the product's own table, such as `open_kinds` of the request forms. Stays |
| A lasting flag: money, a pilot, an alert | `src/feature_flags/keys.py` ([ADR-0020](../adr/0020-feature-flags-with-success-metrics.md)) |
| Is a key or outside service set up? | An environment variable. Never for unfinished work: changing one needs a deploy |

In a new product that no organisation has yet, only the `org` routes behind
`require_org_app` are already off. Its `public`, `me` and `admin` routes, jobs and handlers
need a release switch. A bug fix or a change nobody can see needs none.

## Land a part

The first part declares the switch; later parts only use it.

```python
SHIFT_PAGE = ReleaseSwitch(key="met-shift-page", issue=<number>, remove_by=date(2027, 3, 12))
RELEASE_SWITCHES: tuple[ReleaseSwitch, ...] = (SHIFT_PAGE,)
```

| Part | How it is off |
| --- | --- |
| API route | A last parameter `Annotated[None, Depends(require_flag(SHIFT_PAGE.key))]`, as `PasskeysOn` in `src/auth/passkeys/router.py`: the sign-in answers first, then 404. Put the 404 in `responses`. Not in `dependencies=[…]`, which runs before the sign-in. A changed route asks `is_enabled` and keeps its old answer when off |
| New job, sweep or outbox handler | First line: `if not await is_enabled(session, SHIFT_PAGE.key): return`. Off means no message, no email and no request to outside. What was queued while on is dropped, not kept for later |
| Changed job, sweep or handler | Ask `is_enabled` only around the new step. Never return early: that would stop what already works live and lose its messages |
| Screen | First line of the page: `if (!(await switchedOn(["met-shift-page"])).has("met-shift-page")) notFound();` (`@/lib/switched-on` in GMS Admin). A 404 of its data is not enough: a person without the right may get a 403 first and would see an unfinished page |
| Nothing but the screen (no route, no job) | The page asks, as above, and the switch says `screen_only=True` |
| Menu item | GMS Admin: `releaseSwitch: "met-shift-page"` on the item in `sidebar-items.tsx`; the layout asks the API and leaves it out of the menu and the search. Another staff app: the same two calls, `switchedOn` (`@barrelsgd/auth/server`) and `withoutSwitchedOff` (`@barrelsgd/admin-kit/lib/navigation`) |
| New panel on an existing page | `if (!(await switchedOn(["met-shift-page"])).has("met-shift-page")) return null;`, before the panel reads anything |
| Job that deletes personal data | Never switched off: what was written while on must still go in time |
| Migration | Not switched. It only adds, so the live version runs with it ([workflow](workflow.md)) |

In GMS Admin, calls in one page view with exactly the same keys share one request; the
function in `@barrelsgd/auth/server` asks each time. `switchedOn` reads an error as off:
until the switch is removed, a page can answer "not found" while the API fails. Use it in
staff apps, not on public pages with many visitors: those follow the 404 of their own
data.

Test both sides: on, it works; off, the route is 404 and the old behaviour is unchanged.
Tests run as `local`, where the switch is on. A read route that is still off on staging
needs a line under `sweep.skip` in `scripts/monitoring/contract-checks.json`, as the
passkey routes have, because the staging check expects an answer. The pull request that sets
`staging=True` moves the path to `sweep.approved`, in order.

Do not switch off a security repair, or anything that decides whether a weather warning is
issued or shown: a warning must never depend on a forgotten switch.

## Switch it on

| Where | How | Undo |
| --- | --- | --- |
| Local, tests | On from the start, when `ENVIRONMENT=local` is set. Without `ENVIRONMENT` it is off | |
| Staging | The part that completes the feature sets `staging=True` in the same pull request | A row in the staging admin, switched off: within about a minute |
| Live | After the release is live and the feature passed on staging, the owner creates the row in Admin, Flags: key, enabled, exposed, audience everyone, success metric | Switch the row off: within about a minute |

A page that is already open keeps the answer it was opened with: the minute counts for the
next page load, so ask people to reload when a switch must stop at once.

No code can switch it on in production, only the row. A row always decides over the code.
It can start with one organisation only when every part asks for that organisation:
routes with `require_org_flag`, menu items with `/feature-flags/org/evaluate`. A job or a
menu item that asks without one stays off.
Data written while it was on stays when it is switched off.

## Remove it

`remove_by` is 90 days away at most. When the feature has been on live for two weeks:

1. One pull request deletes the switch, its uses and the old way, and closes the issue. In
   the API a forgotten use fails the type check. In the web apps nothing fails, so search
   for the key: `git grep <key> apps packages scripts` must find nothing.
2. After that release is live, the owner deletes the row. Not before: without its row the
   old version, or a web app that still asks, switches the feature off.
3. The key is never used again.

If the feature is given up, the same pull request deletes its code instead.

## What is checked

`tests/feature_flags/test_releases.py` fails when a switch

- would be on in production without a row, or on staging before `staging=True`;
- has no issue, or ends more than 90 days from now;
- is declared but guards nothing in the API;
- has a key that is also written elsewhere in the API, such as that of a lasting flag.

A date that has passed does not turn the checks red, because that would block everybody.
A live row past the date is on the stale list in Admin. Not checked by a machine: that
every route, job and menu item of the feature asks its switch. The reviewer checks that.
