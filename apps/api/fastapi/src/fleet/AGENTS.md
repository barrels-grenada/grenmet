# Keys and vehicles

- Every query uses the organisation in the member context or event envelope. Keep parent and organisation together on child references.
- Reserve phone requests before locking the key or vehicle. Record the original result in the same transaction. Only transitions.py writes lifecycle states.
- Select key places only for authorised readers. Keep places, names and remarks out of history summaries, bells, audit changes and logs. Work requests include the defect remark, with no holder or reporter details.
- A holder can hand a key to an active member. Changing the deadline or handing it to a contractor requires sign-out permission.
- Keep published check lists. A safety fault blocks even when late or already recorded as a minor defect. A release invalidates the earlier failed check without reviving an older pass.
- A work order reply only updates the order fields. Tenant key events must survive a disabled product.
- See [the API reference](../../../../../docs/api/fleet-reference.md) and the tests under tests/fleet.
