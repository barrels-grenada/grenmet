# Staff tickets API reference

**Status:** Active reference  
**Owner:** Barrels Grenada engineering  
**Last updated:** 2026-12-31

What airport staff report as broken, missing or unclear, until it is done (#5245). Domain
rules: `apps/api/fastapi/src/staff_tickets/AGENTS.md`. Every route starts with
`/api/v1/staff-tickets`, needs a sign-in and an active employment record (403), and answers
404 while the release switch `ops-tickets` is off.

## Kinds and teams

| Kind | Team (role) | Key | Who hears of a new one |
| --- | --- | --- | --- |
| `computers` | `staff-tickets-it` | `staff_tickets.computers.handle` | Everybody in the team |
| `other` | `staff-tickets-duty-manager` | `staff_tickets.other.handle` | Who of the team is on shift by a published roster; when it names none, everybody in the team |

A key counts only when it is held for the whole organisation, by somebody employed there. A kind with nobody in its team
is closed: sending one answers 409.

## Routes

| Route | Who | What |
| --- | --- | --- |
| `GET /options` | Staff | Kinds that are open, and the caller's team lists with what waits |
| `POST ""` | Staff | Report something. `once` makes a repeated form one ticket. 20 an hour |
| `GET /me` | Staff | The caller's own tickets; `closed=true` for the finished ones |
| `GET /team/{kind}` | Team | One state at a time; `mine=true` for what the caller has |
| `GET /team/{kind}/people` | Team | Who a ticket can be given to |
| `GET /{id}` | Reporter, team | The ticket, its history and `can`: what the caller may do now |
| `POST /{id}/assign` | Team | Take it, or give it to a colleague |
| `POST /{id}/pass-on` | Team | To the other team; `null` when the caller can no longer open it |
| `POST /{id}/finish` | Team | Closes it with a word on what was done, which the reporter reads |
| `POST /{id}/reopen` | Reporter, team | Within 30 days, with what is still wrong. 409 when nobody is in the team any more |
| `POST /{id}/withdraw` | Reporter | No longer needed |
| `POST /{id}/messages` | Reporter, team | Both sides read it. 60 an hour. `kind` is the one the page showed: 409 when the ticket went to another team since |

Every step carries the `version` the page showed and answers 409 when the ticket changed
since. One person can take 120 steps an hour; a refused one does not count. A write waits 5 seconds for another one, then answers 409: try again. Somebody else's ticket is 404 everywhere.

States: `received`, `in_progress`, `done`, `withdrawn` (`transitions.py`).

## Notices and keeping

A notice holds the reference and the kind, never what somebody typed, and links to the ticket
in Operations. A closed ticket is deleted with its history after 730 days
(`remove_old_staff_tickets`, daily 04:35 UTC). A ticket that is never closed is never deleted:
the team has to finish it, or the reporter withdraw it.
