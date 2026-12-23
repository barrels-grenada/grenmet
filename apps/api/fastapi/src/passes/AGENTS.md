# Airport passes

Read [the API reference](../../../../../docs/api/passes-reference.md) before changing this domain.

- Main database, `passes` schema. Every route needs an explicit organisation grant and the entitlement. Keep searches, counts, predecessor lookups and mutations scoped in SQL.
- Lock the application before calling `transitions.move_pass`. Approval excludes the applicant. Issue and replacement commit together. Check local dates even if the expiry job is late.
- Keep personal details, numbers, level text and reasons out of logs, audit values, notifications and outbox payloads. Update the export and account deletion step for personal fields.
- Run `tests/passes/`, the cross-tenant matrix and permission checks. HR parking owns vehicle decals.
