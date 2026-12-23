# Requests API reference

**Status:** Active reference  
**Owner:** Barrels Grenada engineering  
**Last updated:** 2026-12-23

Public request forms and the staff inbox behind them (#1892). Domain rules:
`apps/api/fastapi/src/requests/AGENTS.md`. Every route starts with `/api/v1/requests`.

## Kinds

| Kind | Ends with |
| --- | --- |
| `lost_property`, `assistance`, `feedback` | `complete` or `decline` |
| `filming`, `late_opening`, `cold_storage` | `approve` or `reject` (key `requests.requests.approve`) |

States: `new`, `in_progress`, `waiting_for_sender`, `done`, `declined`.

## Public routes

No sign-in. All answer 404 "Site not found" when the site is unknown, does not take
messages, or its organisation is suspended or has no `requests` entitlement.

| Route | Limit per address | Answer |
| --- | --- | --- |
| `GET /public/{site_key}/forms` | 60 a minute | `kinds` open today, `airports` to choose from, `retention_days` |
| `POST /public/{site_key}/requests` | 5 a minute | 201 `reference`, `kind`, `state`, `received_at`; 404 when the kind is closed |
| `POST /public/{site_key}/status` | 10 a minute | body `reference`, `email`; answers `state`, `state_changed_at` only; every mismatch is the same 404 |

Both POST routes apply the site's Turnstile policy (`turnstile_token`, 400 when refused).
`details` in the request body is typed by `details.kind`. `airport` is needed when the
forms route lists airports and refused when it lists none.

## Staff routes

Acting for `X-Barrels-Organisation`, each with one key. A record of another
organisation is 404.

| Route | Key |
| --- | --- |
| `GET /org/requests` (`kind`, `state`, `team`, `mine`, `page`, `size`), `GET /org/requests/{id}` | `requests.requests.read`; assistance requests also need `requests.assistance.read` |
| `POST /org/requests/{id}/start`, `/wait` (mails a question) | `requests.requests.progress` |
| `PUT /org/requests/{id}/assignment` (person, team, both or neither) | `requests.requests.assign` |
| `POST /org/requests/{id}/notes` (never mailed) | `requests.notes.write` |
| `POST /org/requests/{id}/complete`, `/decline` | `requests.requests.complete`, `.decline` |
| `POST /org/requests/{id}/approve`, `/reject` | `requests.requests.approve` |
| `POST /org/requests/{id}/reopen` | `requests.requests.reopen` |
| `GET /org/found-items` (`state`, `category`, `found_from`), `GET /org/found-items/{id}` | `requests.found_items.read` |
| `POST /org/found-items`, `PATCH /org/found-items/{id}` | `requests.found_items.write` |
| `POST /org/found-items/{id}/match`, `/unmatch` | `requests.found_items.match` |
| `POST /org/found-items/{id}/hand-over` (after an identity check) | `requests.found_items.release` |
| `POST /org/found-items/{id}/dispose` (not while matched) | `requests.found_items.dispose` |
| `GET /org/settings`, `PUT /org/settings` | `requests.settings.read`, `.manage` |
| `POST /org/people/export`, `/org/people/erase` (email in the body, audited) | `requests.people.export`, `.erase` |

A move the state refuses is 409. Answers of `wait`, `complete`, `decline`, `approve`
and `reject` are mailed to the sender.

Bundles: `requests-officer`, `requests-assistance`, `requests-approver`,
`requests-manager`, `requests-privacy`, `requests-team`. Members get nothing without
one; organisation owners and admins hold every key, as in every product.

## Settings

`open_kinds`, `airports`, `teams`, `retention_days` (90 to 730, default 180). With no
settings saved, no form is open.
