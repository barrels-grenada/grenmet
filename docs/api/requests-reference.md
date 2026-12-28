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
| `POST /public/{site_key}/requests` | 10 a minute, and 60 an hour that passed the bot check | 201 `reference`, `kind`, `state`, `received_at`; 404 when the kind is closed; 503 with `Retry-After` when too many people send at once |
| `POST /public/{site_key}/status` | 10 a minute | body `reference`, `email`; answers `state`, `decision` (`approved`, `declined`, `done` or null) and `state_changed_at` only; every mismatch is the same 404 |

Both POST routes apply the site's Turnstile policy (`turnstile_token`, 400 when refused)
and take at most 32 KiB (413; 411 without a length).

`request_key` is a random UUID the form makes. The same request sent again with the same
key on the same site answers the first reference and stores nothing; other answers with
that key are a 409. After correcting an airport, send the same key with
`airport_corrected: true` to get the first reference even if the airport differs.
The other answers must still match. This holds after the form closes, its airports
change or a date in the answers passes.

The API checks the size, fields, per-minute limit, site and kind before the bot check.
For a closed kind it checks for a stored submission under the submission lock and
releases the lock before the bot check. After the bot check and the hourly limit it
checks the site again and takes the submission lock. The key is resolved under that lock before airport and date validation. The
number of saved requests never closes a form. Past 30 an hour in one organisation its mails
go out one request a minute, each after the last one waiting, and inbox readers get one notice an hour.
When the next free minute is more than 4 hours away the request is stored without its two
mails; the sender has the reference from the answer. A confirmation that still waits when
staff answer is not sent. Closing or reopening a request also drops every earlier mail to
its sender that has not left yet, so a withdrawn approval cannot arrive after the refusal.

The write waits at most 5 seconds for each lock. After that the answer is 503, nothing is
stored and the same request, with the same `request_key`, may be sent again.

One mailbox gets at most 5 confirmations a day from an organisation, counted across dots
and `+` tags. A suppressed address gets none, also when it is suppressed while the mail waits.

`details` in the request body is typed by `details.kind`. `airport` is needed when the
forms route lists airports and refused when it lists none. If the airport choice is
refused with 422, read the latest forms again and keep the other answers in place.

## Staff routes

Acting for `X-Barrels-Organisation`, each with one key. A record of another
organisation is 404.

| Route | Key |
| --- | --- |
| `GET /org/requests` (`kind`, `state`, `team`, `mine`, `page`, `size`), `GET /org/requests/{id}` | `requests.requests.read`; assistance requests also need `requests.assistance.read` |
| `POST /org/requests/{id}/start`, `/wait` (mails a question; for passenger assistance the question must say how to answer, because the mail does not point to the contact form) | `requests.requests.progress` |
| `GET /org/requests/{id}/assignees` (id and name of members who may open it, and the `teams`), `PUT /org/requests/{id}/assignment` (person, team, both or neither) | `requests.requests.assign` |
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
| `POST /org/people/export`, `/org/people/erase` (email in the body, audited, account session with two-step sign-in) | `requests.people.export`, `.erase` |

A move the state refuses is 409. Answers of `wait`, `complete`, `decline`, `approve`
and `reject` are mailed to the sender, and the subject names the decision. `reopen` mails
that the request is looked at again, without the reason. After the contact details are
removed a request can still be closed: nothing is mailed and the text is not stored.
Nobody decides on a request sent from their own address (409). A request of an approval kind
cannot be approved after that removal, only refused: nobody can tell any more whose it was.

Each history line of `GET /org/requests/{id}` has `mail`: `waiting`, `sent` or `not_sent`
(dropped for a later answer, refused, or not allowed to leave), read from the delivery log.
It is null when the step sent no mail, or the log holds nothing about it any more.
`sent_to_sender` only says that the text was put into a mail.

`steps` of a request lists what the reader may do with it now (`start`, `wait`, `assign`,
`note`, `complete`, `decline`, `approve`, `reject`, `reopen`, `match` a found item), from their keys, the state and
whose request it is. A found item has its own `steps` (`edit`, `match`, `unmatch`,
`hand_over`, `dispose`), the list of items `can_add` and the settings `can_change`. A screen
offers those; each route still decides. `assignee_name` and
`actor_name` are names only, never an address, and null for an account without a name.

Notices to staff (the site's inbox, the bell) and the organisation's history never name the
kind, because their readers may not have `requests.assistance.read`. The mail to the site's
inbox leaves the reference out for the same reason. A reader who finds nothing new after such a
mail can still guess that it was about assistance: accepted, because staff have to be told.

A step on a request (assign, `start`, `wait`, the four that close it, `reopen`) takes
`seen`, the number of `history` lines and which items were shown. The client can
send the two lists or send both lists empty with `items_fingerprint`, the SHA-256
of the sorted matched IDs joined by commas, a slash, and the sorted collected IDs
joined by commas. The API checks the view under the request lock. Any later event
or change to the items makes another action on that view stale (409). For 24 hours
the same writer can resend the same action and answers from the same view and
receive the current request without repeating the write.

Assignment with `take: true` assigns the request to the caller and keeps the current
team. If the request is new and the caller holds `requests.requests.progress`, the same
transaction records the start. From a current view, Take leaves the request as it is
when the caller already holds it. A separate `start` can also send `seen.assignee_user_id`
as shown, including null for nobody. A different assignee answers 409.

Notes take an optional `Idempotency-Key` scoped to the writer and organisation. Within
24 hours, a repeat with the same request and text returns the current request with
`Idempotency-Replayed: true`. A repeat with different text or a different request answers 409.
Ops always sends the key and `opened_at`. The API accepts this optional UTC
timestamp on a keyed note up to two minutes ahead of server time. It refuses the
form once it is 24 hours old. Check the notes before sending again from a fresh form.

`PUT /org/settings` and `PATCH /org/found-items/{id}` take `seen` too: the settings, or the
fields that are changed, as they were shown. Other values there now answer 409 and nothing is
saved, unless they are the ones being sent: the same save again after a lost answer succeeds.
`can_open_found_items` on a request says whether the reader may open its items: the
assistance and approver roles read requests, not found items.

Ops sends the key and `opened_at` with every `POST /org/found-items`. A keyed API
create accepts `opened_at` as an optional UTC timestamp up to two minutes ahead of
server time. When supplied, the API refuses the form once it is 24 hours old and
asks the writer to check the list before opening a fresh form. Without `opened_at`,
the same key and item details replay the save within 24 hours. A repeat after
24 hours can record a second item.

`unmatch` and `hand-over` take the
`matched_request_id` that was shown (null for none at a hand-over) and answer 409 when the
item is matched to another request now. A hand-over with `origin_request_id` also
answers 409 unless the item is matched to that request. An item taken off a request is
an ordinary item again, also when that request's contact details were removed: whoever
collects it later is recorded, and that name goes with the retention period.

Bundles: `requests-officer`, `requests-assistance`, `requests-approver`,
`requests-manager`, `requests-privacy`, `requests-team`. Members get nothing without
one. Organisation owners and admins hold every key except `requests.people.export` and
`requests.people.erase`: those two need the role `requests-privacy`, which an owner with
two-step sign-in gives by name.

## Settings

`open_kinds`, `airports`, `teams`, `retention_days` (90 to 730, default 180). With no
settings saved, no form is open. A request keeps the period its form showed, or
today's setting if that is shorter. The page sends the period it showed as `retention_days`,
so a setting raised while somebody fills in the form does not lengthen it.

## One person's data

The export holds everything stored under the address, internal notes and requests other
people sent with it included. Without `requests.assistance.read` it leaves assistance
requests out and gives their number in `assistance_left_out`. `collected_by` can name
somebody else, who came for the item: decide on that name before you pass the export on.
A matched item that is still held is left out, and so is the log of the mail sent to the
person about these requests.

Erasing covers every kind and the mail to the sender of the erased requests; the
organisation's other mail stays, and so does a request that arrives at the same moment,
with its confirmation.
