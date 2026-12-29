# Airport tenancies

Read the [reference](../../../../../docs/api/tenancies-reference.md) and ADR-0067.
Main database, `tenancies` schema. Every route requires a grant-only organisation
key; an owner with two-step sign-in gives the roles. Scope every lookup and count to the header organisation, including child IDs.
The unit and company lists accept exact ID filters for reads before edits and for
the company contacts page.

- Lock the parent before writes. Only `transitions.move_tenancy` changes status.
  The database reserves half-open dates while active or ending.
- Roles stay small and none contains another. A new action gets its own key, one line in the role table of the reference and one in `tests/tenancies/test_roles.py`.
- The account that recorded a handover last cannot confirm it. The typed names are names recorded, never signatures.
- Confirmed handovers are final. After closure only returns, losses and withdrawals are possible.
- A numbered item is out once per organisation: the partial unique index decides.
- Keep contacts, notes, reasons and recorded names out of audit values, notifications and logs. Store private upload
  IDs only. The worker queues reminders in the notification transaction.
- Change contacts through `service.set_contacts` only: it raises the revision and writes the history row.
- Every refusal says the reason and the next step.
- `privacy.py` exports and removes a contact person; extend it with every new
  column that names somebody.
- Check `tests/tenancies/` and `tests/test_cross_tenant_access.py`.
