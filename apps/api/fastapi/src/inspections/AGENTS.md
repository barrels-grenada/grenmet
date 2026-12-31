# Inspections

Checklists, plans, inspections and findings for an organisation (ADR-0067,
#1881). Contract, states and messages: `docs/api/inspections-reference.md`.

## Invariants

- Every query filters by `organisation_id`; another organisation's record is 404.
- One permission key per action; only the `inspections-*` bundles (and owners and
  admins) hold them. No API key reaches the product.
- A published template version never changes; an inspection keeps its version.
- Checklist and plan creation can reserve an idempotency key in the write
  transaction. Plan creation holds the organisation's plan-count lock. Compare
  any supplied plan state key after taking the plan row lock.
- A finished inspection is locked. A correction is a new entry. Answers are
  append-only; a replayed `client_key` is answered, a changed one refused.
- The server's clock decides state; the phone's time is evidence and only orders
  answers to one criterion.
- Never import `workorders` or `cases`. Work orders are reached by the outbox
  (`messages.py`); `safety_case_*` on a finding is only a place for a later link.
- A work order never closes a finding; a person does.
- Reopening a finding keeps the previous request and version for repair attribution.
  Replay a solution when an order is first heard of. Check that an incoming current
  assignee still has an account, holding the account lock before the finding lock.
- `person_work` subjects, and the words, photos and findings of such an inspection,
  are shown only with `inspections.persons.read` or to the inspector who started it
  (`readers.shows_person`, `readers.readable`). Others read their own answers in full,
  and of the rest neither the words, who gave them, nor the level. Its work order
  carries the
  checklist's name of the fault and no more.
- The starter checklist stays a draft: the authority approves and publishes it.
- Every status write goes through `transitions.py`.

## Tests

`tests/inspections/`, plus the cases in `tests/test_cross_tenant_access.py`.
