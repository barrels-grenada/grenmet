# Work orders

Barrels Grenada owns this organisation module (ADR-0067, #1880). Read the
[API reference](../../../../../docs/api/workorders-reference.md) before changing it.

- Use the main database and the manifest in register.py. Require one organisation
  key per action. Only explicit maintenance grants convey data access. Scope every
  lookup, including parent references, file ids, label codes and counts.
- Hold the order lock through the version check, child writes, status feedback and
  commit. Use transitions.move_order for every status change. Service functions
  flush. The router, job or outbox drain commits.
- Keep text and checklist contents out of audit history. Preserve asset codes and
  order history on retirement. Store private upload ids only.
- Anchor preventive work to the first Grenada date. Advance the schedule in the
  same transaction as its single catch-up order. Other products communicate
  through workorders.open and workorders.changed only.
- Check tests/workorders, the workorders cases in tests/test_cross_tenant_access.py,
  the permission snapshot, state machine inventory and main migration drift.
