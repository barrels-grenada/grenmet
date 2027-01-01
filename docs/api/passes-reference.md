# Airport access passes

**Status:** Active API reference for #1888 (ADR-0067)  
**Owner:** Barrels Grenada engineering  
**Last updated:** 2026-12-23

Use an account session and `X-Barrels-Organisation` under `/api/v1/passes/org`.
The organisation must have `passes` enabled. There are no API key scopes.

Applying is not confidential: its keys are ordinary, so owners and administrators can
apply without a role. The desk's and the manager's keys are grant-only. An owner with
two-step sign-in gives and ends those roles through the
[team routes](organisations-reference.md) without holding them.

## Routes and roles

Paths below are relative. Permission keys start with `passes.`. All roles
can use `GET /levels`, `GET /conditions` and `GET /me` (`levels.read`, or `applications.read` for the team). Paged responses contain `data`, `count`,
`page` and `size`. Counts apply the same filters as the page.

| Role | Method and path | Key suffix |
| --- | --- | --- |
| `passes-applicant` | POST /applications | applications.submit |
| Applicant | POST /applications/{pass_id}/resubmit | applications.resubmit |
| Applicant | GET /personal-data | applications.export |
| `passes-security-manager` | PUT /levels | levels.save |
| Manager | POST /conditions | levels.save |
| Manager | POST /applications/{pass_id}/approve | applications.approve |
| Manager | POST /applications/{pass_id}/return | applications.return |
| Manager | POST /applications/{pass_id}/reject | applications.refuse |
| Manager | POST /applications/{pass_id}/revoke | cards.revoke |
| Manager | GET /api/v1/audit/passes/{organisation_id} | history.read |
| `passes-security-desk` | POST /applications/{pass_id}/issue | cards.issue |
| Desk | POST /applications/{pass_id}/lost | cards.lost |
| Desk | POST /cards/{pass_id}/return | cards.return |
| Desk | POST /check | cards.check |
| Desk | POST /visitors | visitors.issue |
| Desk | GET /colleagues (host and escort of a visitor) | visitors.issue |
| Desk | POST /visitors/{visitor_id}/return | visitors.return |
| Desk | GET /visitors (`overdue=true` for those past their time) | visitors.read |
| Desk and manager | POST /search and GET /applications/{pass_id} | applications.read |

## Application and review

The initial level codes are `restricted` (whole restricted area),
`ramp-terminal` (ramp and terminal), `ramp-operator` (vehicle operator on
the ramp), `terminal` (terminal building) and `landside`. PUT a code, label,
enabled flag and `max_months` (default 24) to add or override an organisation choice.
You can send the level read in `replaces` (null for a new one) to check for a stale edit. The application
keeps the label selected at submission. Disabling a level blocks new selections.

The manager publishes the conditions a holder agrees to. Each text is a new version and
names the one it `replaces` (409 when somebody else published meanwhile); earlier
applications keep theirs. `GET /conditions` gives the text in force, or `current: null`.
`conditions_version` of an application must be that version (409), and nobody can apply
before a text is published.

`GET /me` gives the pass keys of the caller, and the name and phone of their account to
fill in the form.

Submit `applicant_name`, `company`, `phone`, `level_code`, `action`,
`conditions_version` and `agreed: true`. The API records the signed-in account
and acceptance time. Actions are `new`, `renewal`, `replacement`,
`change_details` and `other` (requires `note`). Renewal, replacement
and change of details require `previous_id` belonging to the same account and
organisation. A renewal starts after the present pass. When that pass already runs as long
as the level allows from today, the renewal is 409 with the first day on which it is
possible; an approval with a last day that is not after the present one is 422.

| From | Allowed next states |
| --- | --- |
| submitted | approved, refused, changes_requested |
| changes_requested | submitted, with a corrected application and fresh agreement |
| approved | issued, or refused while there is no card |
| issued | returned, lost, revoked, replaced, expired |
| replaced | returned, when the old card is handed in |
| expired | returned, when the card is handed in; it can still be renewed |

All other states are final. A return for correction, refusal, loss or
revocation requires a nonblank `reason`. Nobody decides on
or issues their own pass, whatever roles they hold (403). A desk officer can report
their own card lost but cannot record its return. Approve, return and reject
carry the `version` that was read; when the application changed since, the answer is
409. A correction may send the same field to require the version that was returned.
The approver sets `last_day`, at most `max_months` of the level from today, and
may set `allow_second`. The applicant must be an active member at approval and at
issue (409).
Row locks serialise decisions. Issuing or ending a card takes the applicant's account
lock first, as account deletion does. An incompatible move or duplicate issue
returns 409. A foreign record ID and an unknown ID both return 404.

Issue supplies `number` and `valid_from`. The approved last day stands, and the level
must still be in use (409). The API records the issuer and time. Numbers are
case-insensitive and unique within the organisation. A replacement or a change of
details that starts today or earlier ends an issued predecessor immediately. For a
future first day, the predecessor can be used through the previous Grenada day,
within its original approved dates. If the replacement is lost, revoked or handed in
before it starts, the old card gets its saved last day back if it is still issued,
up to the day before another issued card takes over. An expired card stays due for
collection because the desk may have already acted on the expiry. Issue refuses a
first day that would leave a gap after a currently valid card. The predecessor can
still be reported lost and invalidated immediately. A predecessor already lost or
handed in stays invalid.
If a future renewal was replaced before it started and that replacement is also
cancelled before use, another renewal can be issued for the original card.
Revocation also revokes every issued successor in the same chain and puts each card on the collection list.
A manager can revoke later issued cards from an expired or replaced predecessor. The
predecessor keeps its status and collection state. If no later issued card remains,
the API returns 409. The detail response sets `has_issued_successors` when the manager
can take this step.
A renewal leaves the prior card on its own dates, so its first day comes after
them. While the prior card is valid, the renewal must start by the next Grenada day
after it ends. The ended card may be handed in first.
One person has one valid pass on any day: an overlapping second one is refused at issue
(409) unless the approver allowed it.

`left` says that the holder is no longer an active member or their account is switched off,
`to_collect` that the card must come back. `revoked_before` tells the manager that
another pass of this person was revoked. A revocation also refuses the approved
applications of that person that have no card yet and advances the versions of submitted
applications. Reviewers must reload to see the warning before deciding.

Application creation and visitor issue accept an optional `Idempotency-Key` header.
Repeating the same request with that key within 24 hours returns the existing record.
Reusing the key with different details is 409. Keys are scoped to the caller,
organisation and operation.

The pass answer includes `cancelled_before_use_at`, a nullable timestamp for a
successor card cancelled before its first day.
The answer shows the name on the account that applied (`account_name`) beside the typed
name, and `mine`. `note` and the reason of a refusal or return are for the manager and
the applicant; the desk gets null. The applicant never sees who issued the card.

## Desk and privacy

- POST a JSON body with `number` to check. The answer holds `valid`, `reason`, `level`,
  `valid_from` and `valid_to`, nothing about the person. `reason` is `lost`, `revoked`,
  `ended`, `returned`, `replaced` or `left`, and null for a valid pass, one not yet
  begun and an unknown number. Foreign and unknown numbers give the same answer. The
  check applies midnight in Grenada itself.
- A pass counts as not valid (`left`) as soon as the holder is no longer an active
  member. `to_collect: true` in the search lists the cards that must come back until
  they are returned: those cards, and every card that ended or was
  replaced or revoked. A revoked pass stays `revoked` when its card is back; `collected_at` holds the time.
  Desk officers with `cards.return` still see cards awaiting collection after account
  deletion, and can open the card and record its return by ID. These responses set
  `holder_deleted` and leave holder details blank.
  Membership is read live: somebody who joins again before that has a valid pass again.
- Search accepts `status`, `q` (literal name, company or number),
  `expiring_days`, `to_collect` and `waiting`. Waiting selects other applicants' submissions
  for managers, approved applications for the desk and corrections for the
  applicant. Use `?waiting=true` on the applicant's paged JSON export.
- Visitor passes record `visitor`, `company`, `host`, `escort` and `hours`
  (1–24 from issue). The list holds every visitor pass that is out until it
  is returned, and `overdue=true` keeps only those past their time.
- The hourly worker records each 30-day and 7-day reminder with its
  notification. It catches up a missed threshold while the pass is still
  issued and unexpired. When both were missed, or a pass is issued for
  seven days or less, one reminder is sent. A successor starting by the next
  Grenada day after expiry suppresses the reminder. The holder must still have
  applicant access.
- Loss and revocation enqueue `opslog.entry_post` with a generic message,
  time and opaque record reference. The change history is a
  subject of its own (`passes`), read with `history.read`, and excludes personal and
  free-text values. New level history records that the label changed and omits level
  codes. Account deletion revokes issued passes, clears applicant details
  and unlinks applications. The number remains reserved against reuse.
  Visitor, host and escort are free text without an account link. Account
  deletion and export never guess identity by name.
