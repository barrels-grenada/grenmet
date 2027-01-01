# Security shifts

**Status:** Active API reference (ADR-0067)

**Owner:** Barrels Grenada engineering

**Last updated:** 2026-12-30

Posts, patrol rounds, handovers and security reports of an airport's guards. Use an
account session and `X-Barrels-Organisation` under `/api/v1/guarding/org`. The
organisation must have `guarding` enabled; nobody has it by default. There are no API key
scopes.

What guards do and report is confidential, so all keys of the work are grant-only:
owners and administrators do not hold them. An owner with two-step sign-in gives the roles
through the [team routes](organisations-reference.md) without holding them. The product
ships without posts or patrols.

A role says what a person may do, a list says at which airports. The security manager keeps
it (`PUT /setup/staff/{user_id}`, with the airports the page showed; 409 when they moved
on). Every record of another airport answers 404. Without an airport there is no board
(`no_airport`), but a report can still be written, about any airport. A person always reads
the reports and rounds that are their own. Whoever holds `setup.read` works with every
airport. The list alone gives nothing: the role is checked on every request. A person who
gets a Security role back finds the airports that were chosen before.

A person stands at one post, so a new post ends the one before, also at another airport.
Report numbers count for the whole organisation.

## Roles, routes and keys

Each role holds the one before it. Keys start with `guarding.`. `GET /me` gives the
caller's keys, and an empty list to a member without a role.

| Role | Method and path | Key suffix |
| --- | --- | --- |
| `guarding-officer` | GET /board, /rounds, /rounds/{round_id}, /shifts, /shifts/{shift_id} | board.read |
| Officer | POST /duties, /duties/{duty_id}/leave | duties.write |
| Officer | POST /rounds, /rounds/{round_id}/points/{point_id}, /rounds/{round_id}/finish | rounds.write |
| Officer | POST /reports, /reports/{report_id}/notes; GET /reports and /reports/{report_id} for their own | reports.write |
| `guarding-supervisor` | GET /people?airport= | people.read |
| Supervisor | POST /duties/assign; leave a post and finish a round for another person | duties.assign |
| Supervisor | GET /reports and /reports/{report_id}, all of their airports | reports.read |
| Supervisor | PUT /reports/{report_id}/incident | reports.link |
| Supervisor | POST /reports/{report_id}/close | reports.close |
| Supervisor | POST /shifts/start | shifts.start |
| Supervisor | POST /shifts/{shift_id}/handover | shifts.handover |
| Supervisor | POST /shifts/{shift_id}/accept | shifts.accept |
| `guarding-manager` | GET /setup | setup.read |
| Manager | POST /posts, /patrols; PATCH /posts/{post_id}, /patrols/{patrol_id}; PUT /setup/staff/{user_id} | setup.manage |
| Manager | GET /api/v1/audit/guarding/{organisation_id} | history.read |

## Rules

- **Posts.** A person is at one post at a time: taking another ends the first at the same
  moment. A post can hold several people. `relieves` ends the duty of the person who
  leaves and carries their `note`, which stands on the board for 24 hours. Leaving twice
  with another note is 409, so no note is lost in silence. Only an active account can be
  placed. A post out of use stays on the board while staffed or while it has a current
  note. People can still leave it, and nobody can take it or be placed there.
- **Rounds.** A round copies the points of its patrol when it starts. One round at a time
  for each person, and only they check its points. A supervisor of the airport can end it,
  also after the guard lost the role or left; `finished_by` says who did. A point is `ok`
  or `problem`; a problem needs a text, makes a security report of kind `patrol` in the
  same step and cannot be taken back. Finishing with points not checked needs a reason and
  counts as stopped. When an account closes or loses its airport, a round counts as
  stopped only if a point remains unchecked. The server's clock counts; a round needs a
  connection.
- **Shifts.** One runs at an airport at a time. Duties, rounds and reports do not need
  one. The handover keeps who stood where, the rounds and the number of reports at that
  moment. Both report counts come from the same query and cutoff. The saved record never
  changes. Another person accepts it. An unaccepted handover keeps its airport on the board
  and the next shift can start. Running work and current duty notes also keep an airport in
  sight. The preview and the record include notes from the last 24 hours, including those
  on posts out of use, and rounds that count for this shift, including those on retired patrols.
- **Reports.** The reference is `SEC-<year>-<number>`, by organisation and Grenada year.
  The new year begins at 04:00 UTC for numbering.
  The first text never changes; notes are added, also after closing. Closing needs an
  outcome, and like linking it belongs to people who work at that airport (`in_charge`). A
  report can name one open incident the caller may read, at the same airport or with no
  airport recorded. Readers of incidents do not see the report. Nothing is deleted automatically.
- **Two people.** Closing your own report and accepting your own handover is 409 without
  `alone_reason`. The reason stays on the record as `closed_alone` or `accepted_alone`.

## Sending twice

After a lost answer, read the record again. A successful repeat returns the current
record, which can include later changes.

| Second press while the same state still holds | Answer |
| --- | --- |
| Create a post or patrol with the same name at that airport | 409, including a retired name |
| Edit a post or patrol with the old revision | 409 |
| Set the same airports for a person | 200, even with the old `shown` list. A different choice against a stale list gets 409. |
| Take or assign the same current post | 201 for the existing duty. Repeating relief needs the same note on the ended duty. |
| Leave the same duty | 200 with the same note, 409 with a different one |
| Start the same running round | 201 for that round |
| Repeat a point or finish | 200 for the same result and words. Changing a reported problem or a recorded stop reason gets 409. |
| Start a shift while one runs at that airport | 409, even for the person who started it |
| Hand over, accept or close | 200 for the same person and recorded words, 409 if they differ |
| Send a report or add a note | 201 once per person and `Idempotency-Key` for the same request. Without a key each send creates a record. |
| Link the same incident | 200, even after it closes. A different link gets 409. |

## Records and people

The Guarding database downgrade locks all tables in its schema and refuses
while any hold records.

Closing an account ends its open duties and rounds permanently and leaves its airports and shifts in place.
Starting a shift, sending a report and adding a note each check that the account is still active.
Officers read a handover without the number of reports. A deleted
account ends its open post and round and leaves the list of airports; the records keep its id, which then names
nobody. The personal data download says that these records belong to the organisation.
Report locations and patrol point labels may contain personal data and are kept as
organisation records.

S.R.O. 9 of 2026 (Civil Aviation Security Regulations), regulation 44, asks an aerodrome
operator to keep a record of security incidents for at least 90 days. The report kinds
follow its list where they can. The security manager decides how long reports stay and
what may be written in them; this API does neither.

## Screens

`apps/web/ops`, under `/<org>/security`: the board (`?airport=`), `/setup`, `/shifts`,
`/shifts/<id>`, `/rounds/<id>`, `/reports`, `/reports/new` and `/reports/<id>`. What each shows is
in [the Ops design](../design/ops.md), part 18.

- Reads are in `src/lib/guarding/data.ts`, forms in `inputs.ts`, form pages and notice codes in
  `pages.ts`, writes in `steps.ts`. The routes are `[part]/[id]/[step]/route.ts` and
  `register/[step]/route.ts` under `src/app/api/org/[org]/security`.
- A new report offers both airports. A known `?airport=` from the board selects one first.
- The incident chooser pages through eligible open incidents in groups of 50 with `?page=`.
- A name, a post or the text of a report never goes into an address or a log line.
- When the airport incidents cannot be read, the report page says so. It does not look like
  "nothing to link".
