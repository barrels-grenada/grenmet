# Requests API reference

**Status:** Active reference  
**Owner:** Barrels Grenada engineering  
**Last updated:** 2027-01-02

Public request forms and the staff inbox behind them (#1892). Domain rules:
`apps/api/fastapi/src/requests/AGENTS.md`. Every route starts with `/api/v1/requests`.

## Kinds

| Kind | Ends with |
| --- | --- |
| `lost_property`, `assistance`, `feedback`, `noise` | `complete` or `decline` |
| `filming`, `late_opening`, `cold_storage`, `footage` | `approve` or `reject` (key `requests.requests.approve`) |

Noise complaints record the day, Grenada time, place in words, sound and frequency.
The system makes no attribution. Camera footage requests record one place in public
words, a reason, whether the sender appears (yes, no or unsure) and an optional police
or insurance reference. Both use a past occurrence within 365 days. Footage takes one
interval of 1 to 60 minutes on that day, ending no later than now in Grenada.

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
that key are a 409. This holds after the form closes, its airports change or a date in the
answers passes.

Sending works in this order: size, fields, the limit a minute, the site and form, the bot
check with no transaction open, the limit an hour, the site and form again, the write. The
number of saved requests never closes a form. Each organisation has separate hourly
counts and mail schedules for footage and for all other requests. Past 30 an hour,
each queue sends one request's mail a minute and alerts its readers once per clock hour.
When the next free minute is more than 4 hours away the page gives the sender the
stored reference and the service skips the mails. A confirmation that still waits when
staff answer is not sent. Closing or reopening a request also drops every earlier mail to
its sender that has not left yet, so a withdrawn approval cannot arrive after the refusal.

The write waits at most 5 seconds for each lock. After that the answer is 503, nothing is
stored and the same request, with the same `request_key`, may be sent again.

Each queue allows up to 5 confirmations per mailbox per organisation in 24 hours,
counting dots and `+` tags together. Daily counts, the reason on the received step,
mailbox locks and pacing locks are local to that queue. Visitor limits, Turnstile,
the site and request key used for retries, and address suppression apply across forms.
A suppressed address gets no mail, including mail still waiting.

`details` in the request body is typed by `details.kind`. `airport` is needed when the
forms route lists airports and refused when it lists none.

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

The inbox returns `visible_kinds` for its filter. Every footage read and action
also needs `requests.footage.read`. Without it, inbox rows and totals omit footage
even with a kind filter, and a direct lookup returns 404. Only readers with both
keys can be assigned. Opening a public form grants no access to submissions.

Footage requires `approve` or `reject` and refuses `wait` (409). Both decisions
use fixed instructions to call the airport with the reference. The API substitutes
those instructions for any supplied answer, including the required field on refusal.
There is no upload or delivery of footage.

A move the state refuses is 409. Answers of `wait`, `complete`, `decline`, `approve`
and `reject` for the other kinds are mailed to the sender, and the subject names the decision. `reopen` mails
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

An assignment step records the chosen person's `assignee_user_id` separately from the
actor. The history resolves `assignee_name` when read. The ID is null for other steps,
team-only assignments, clearing a person and older entries without a recorded assignee.
Both staff IDs remain when sender details are removed. Neither goes in the step text.

Footage arrivals alert only active readers with both keys. If nobody receives the
arrival notice, including when the organisation or all readers switch it off, the
service logs one neutral warning with the organisation ID. The site inbox
receives notices for other kinds, with the kind and reference omitted. Assignment
notices go only to the selected eligible reader.

Footage steps and their actors appear only in the permission-checked request history.
The shared organisation audit tracks other requests including assignment, state,
closing and removal. It excludes mail scheduling. Person export and erasure entries
record the operator and the count of non-footage requests handled.

A step on a request (assign, `start`, `wait`, the four that close it, `reopen`) takes `seen`: the
number of `history` lines, `found_item_ids` and `collected_item_ids` that were shown. It is
compared under the lock of the request, and a colleague's later step answers
409 with nothing done; one's own does not count. A later match or hand-over always does,
one's own too, because the history does not hold it.

`PUT /org/settings` and `PATCH /org/found-items/{id}` take `seen` too: the settings, or the
fields that are changed, as they were shown. Other values there now answer 409 and nothing is
saved, unless they are the ones being sent: the same save again after a lost answer succeeds.
`can_open_found_items` on a request says whether the reader may open its items: the
assistance and approver roles read requests, not found items.

`POST /org/requests/{id}/notes` and `POST /org/found-items` accept an optional
`Idempotency-Key`. Repeat the same write with the same key to read the current
record with `Idempotency-Replayed: true`. Changing the write under the same key
returns 409 while the key is held. Ops sends the time the form opened as
`opened_at` and asks staff to check the record before using a fresh form.
If supplied, `opened_at` requires a key, may be up to two minutes ahead of the
server and expires after 24 hours (422). Without `opened_at`, keys last 24 hours
from the first write. Old clients may still write without a key.

`unmatch` and `hand-over` take the `matched_request_id` that was shown (null for none
at a hand-over) and answer 409 when the
item is matched to another request now. An item taken off a request is an ordinary item
again, also when that request's contact details were removed: whoever collects it later is
recorded, and that name goes with the retention period.

Bundles: `requests-officer`, `requests-assistance`, `requests-approver`,
`requests-manager`, `requests-privacy`, `requests-footage`, `requests-team`. Members get
nothing without one. Even owners and admins need named grants for
`requests-privacy` (export and erase) and `requests-footage` (footage access only).
An owner with two-step sign-in grants each separately to another member.
A job template cannot suggest either role. Pair the latter with `requests-approver` for a member who decides footage requests.

## Settings

Opening camera footage requires an active member with both `requests.requests.read`
and `requests.footage.read`. Otherwise the save returns 409 with the reason.
This check runs when the form changes from closed to open.

`open_kinds`, `airports`, `teams`, `retention_days` (90 to 730, default 180). With no
settings saved, no form is open. A request keeps the period its form showed, or
today's setting if that is shorter. The page sends the period it showed as `retention_days`,
so a setting raised while somebody fills in the form does not lengthen it.
For footage the server caps the promise at 90 days. The daily job clears contact
details, answers, history text and sender mail 90 days from receipt, even while
open. The normal reference, kind, state and dates remain.

## One person's data

The export holds everything stored under the address, internal notes and requests other
people sent with it included. Without `requests.assistance.read` it leaves assistance
requests out and gives their number in `assistance_left_out`. Export and erasure
include footage only with `requests.footage.read`. Both responses return
`footage_included` based solely on this grant, even for an empty result. When
false, have an operator with the grant perform the action too. `collected_by` can name
somebody else, who came for the item: decide on that name before you pass the export on.
A matched item that is still held is left out, and so is the log of the mail sent to the
person about these requests.

Erasing covers assistance and the mail to the sender of the erased requests. The
organisation's other mail stays, and so does a request that arrives at the same moment,
with its confirmation.
