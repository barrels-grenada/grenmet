# Keys and vehicles

- Every query uses the organisation in the member context or event envelope. Keep parent and organisation together on child references.
- Reserve phone requests before locking the key or vehicle. Record the original result in the same transaction. Only transitions.py writes lifecycle states.
- Only a named grant of fleet-key-places reveals what a key opens. A writer may still update it. Never put it in the key note. Keep places, names and remarks out of key history, bells, audit changes and logs. Vehicle history keeps the old and new text of a changed detail; the audit does not. Work requests include the defect remark, with no holder or reporter details.
- Offering and withdrawing require handover permission. Any active member of an enabled organisation can see their own keys and answer their own offers. Custody, deadline and overdue reminders stay with the holder until the recipient accepts. Only the holder can withdraw or replace the offer. Only the recipient can answer.
- Officers transfer immediately for another holder or to a contractor. A handover keeps the loan, so desk changes, returns, losses and recoveries name the observed custody_id, and offer responses the loan and the offer. A return, loss or change of holder clears any offer. Tenant messages leave offers alone.
- Daily cleanup removes phone receipts older than 60 days in batches. Remove contractor details by completed loan, even during another loan.
- Keep published check lists. A safety fault blocks even when late or already recorded as a minor defect. Match the block ID on release and exclude repairers of any defect since last release, including those named on work orders, and refuse while the order of a repaired fault is unsettled. While Work orders is switched off no news can come: then only whoever has the order is refused, and the release event says that it did not wait. On again, an unfinished order from before the last release counts too. News without `completions` still names its `repaired_by`. Only checks that name the present release_id count, never a comparison with a phone clock.
- A work order reply only updates the order fields. Tenant key events must survive a disabled product.
- With Work orders on, release confirms the settled order and the version Fleet heard.
  Take the vehicle lock first, then the Work orders source locks in defect ID order.
- See [the API reference](../../../../../docs/api/fleet-reference.md) and the tests under tests/fleet.
