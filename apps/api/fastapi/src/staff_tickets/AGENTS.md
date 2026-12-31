# staff_tickets: agent context

**Owner:** Barrels platform, for airport staff (#5245). What staff report as broken, missing or unclear, and its way to done. Contract: `docs/api/staff-tickets-reference.md`. Not `ticketing`: that sells tickets to events.

- **The airport's choices are in `kinds.py`:** which kinds, which team each goes to, who of a team hears, how long a closed ticket stays. Change them there only.
- **Who:** the organisation comes from the employment record (`access.context_for`). Reporting needs no key. A team is everybody with its key for the whole organisation; a grant for a department or oneself opens nothing, and `team_of` leaves out who is not employed there.
- **Who sees it:** `access.may_open` only. Everybody else gets 404, also on every step. Passing a ticket on takes it out of the old team's sight.
- **A ticket nobody would read is refused** (409): a kind is open only while somebody holds its role.
- **"Something else"** goes to the duty managers on shift. The roster is HR's: ask `src/staff/on_shift.py`, never HR. When it names none, all of them hear.
- **Steps** go through `transitions.move_ticket`, under the ticket's lock, with the `version` the page showed. A message is no step and moves no version; `once` makes a repeated form or message one.
- **Notices carry the reference and the kind, never what somebody typed**, and go to nobody outside the ticket (`recipients_only`).
- **A safety report is not a ticket** (`cases`). Never copy one into the other.
- **Everything is off** while the release switch `ops-tickets` is, except the job that removes old tickets.

Out of scope so far: photos, tenants and passengers, promised times, Cleaning (Janitor) and Building and equipment (work orders). Those two go to the lists the teams have, through a hook or the outbox, never an import.

Tests: `tests/staff_tickets/`.
