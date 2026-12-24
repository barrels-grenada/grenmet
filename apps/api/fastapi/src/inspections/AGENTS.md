# Inspections

Checklists, plans, inspections and findings for an organisation (ADR-0067,
#1881). Contract, states and messages: `docs/api/inspections-reference.md`.

## Invariants

- Every query filters by `organisation_id`; another organisation's record is 404.
- One permission key per action; only the `inspections-*` bundles (and owners and
  admins) hold them. No API key reaches the product.
- A published template version never changes; an inspection keeps its version.
- A finished inspection is locked. A correction is a new entry. Answers are
  append-only; a replayed `client_key` is answered, a changed one refused.
- The server's clock decides state; the phone's time is evidence and only orders
  answers to one criterion.
- Never import `workorders` or `cases`. Work orders are reached by the outbox
  (`messages.py`); `safety_case_*` on a finding is only a place for a later link.
- A work order never closes a finding; a person does.
- `person_work` subjects, and the words, photos and findings of such an inspection,
  are shown only with `inspections.persons.read` or to the inspector who started it
  (`execution._shows_person`, `readers.readable`). Its work order carries the
  checklist's name of the fault and no more.
- The starter checklist stays a draft: the authority approves and publishes it.
- Every status write goes through `transitions.py`.

## Tests

`tests/inspections/`, plus the cases in `tests/test_cross_tenant_access.py`.
