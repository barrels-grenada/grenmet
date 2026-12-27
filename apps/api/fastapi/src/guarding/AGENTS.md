# Security shifts

Read [the API reference](../../../../../docs/api/guarding-reference.md) before changing this domain.

- Main database, `guarding` schema. Every key of the work is grant-only: owners and administrators do not see it. Three roles in a ladder, each holding the one before it.
- This repository is public. Never add a real post, patrol, procedure, weak point or number of guards, not in a test, a seed, a comment or a screenshot. The product ships empty.
- Duties, rounds and reports stand on their own. A shift is a window over them; never make one of them need a shift.
- A report's first words never change. Later facts are notes, also after closing. No route deletes or rewrites a report.
- One person never closes their own report or accepts their own handover without a stated reason on the record.
- A role says what, `places.py` says at which airport. Every new route goes through `places.mine`: another airport answers 404, a person without an airport sees none, and what somebody wrote or walked themselves stays theirs. Only `guarding.setup.read` opens every airport.
- Keep text, places, names and kinds of reports out of logs, audit values, notifications and stored answers.
- "Security" in this code base mostly means the security of the software. This domain is `guarding`.
- Run `tests/guarding/`, the cross-tenant matrix and the permission checks.
