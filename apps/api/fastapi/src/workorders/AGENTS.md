# Work orders

Barrels Grenada owns this organisation module (ADR-0067, #1880). Read the
[API reference](../../../../../docs/api/workorders-reference.md) before changing it.

- Use the main database and the manifest in register.py. Require one organisation
  key per action. Scope every
  lookup, including parent references, file ids, label codes and counts.
- Hold the order lock through the version check, child writes, status feedback and
  commit. Use transitions.move_order for every status change. Service functions
  flush. The router, job or outbox drain commits.
- Every order POST runs once per person, order and Idempotency-Key (router._once).
  Store only the order id for a replay, never content. Lines and ticks take no version;
  a tick names the `opening` it was made on, because a reopening clears the checklist.
- history.record writes every step in the same transaction. The reason for sending
  work back lives in its line only, so hiding the line hides it.
- Copy a photo of another module through photos.request_copies. Never let an order
  wait for it or fail with it. A copy given up is followed by DISCARD_TOPIC.
- Whoever completed the work never closes it. Going back from done needs the close
  key and a reason.
- Take service.lock_source before an order row lock. One unfinished order per source;
  WorkOrderRequest remembers every request id, refused ones too.
- Opening, reopening and sending back take the source lock before writing. The
  settlement check holds the same lock until the source has solved. It compares with
  `announced_version`, which `service.announce` sets: never count events by their clock. Work orders never locks a
  row of the source.
- messages.WorkOrderChanged is the agreed payload. Change it only together with
  every module that reads it.
- Keep text and checklist contents out of audit history. Preserve asset codes and
  order history on retirement. Store private upload ids only.
- Anchor preventive work to the first Grenada date. Advance the schedule in the
  same transaction as its single catch-up order. Requests and updates use outbox
  messages and integration events. Inspections confirms settlement through the
  registered organisation hook.
- Asset and schedule changes with a stale version return 409. Callers that omit
  the version work as before.
- Ending a schedule is permanent and requires `workorders.schedules.end`. Ended
  schedules are excluded from both active and paused lists.
- Check tests/workorders, the workorders cases in tests/test_cross_tenant_access.py,
  the permission snapshot, state machine inventory and main migration drift.
