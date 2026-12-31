# Airport passes

Read [the API reference](../../../../../docs/api/passes-reference.md) before changing this domain.

- Main database, `passes` schema. The security team's keys are grant-only, the applicant's are ordinary. Keep searches, counts, predecessor lookups and mutations scoped in SQL.
- Lock the application before calling `transitions.move_pass`. Approval, issue, revocation and corrections take the applicant's account lock first. Revocation also advances pending review versions. Nobody decides on or issues their own pass. Validity reads membership live. Issue and replacement commit together. Check local dates even if the expiry job is late.
- `conditions` holds every published text; an application agrees to the version in force. A card stays on the collection list until it is returned, also after it ended or was replaced.
- Keep personal details, numbers, level text and reasons out of logs, audit values, notifications and outbox payloads. Update the export and account deletion step for personal fields.
- Run `tests/passes/`, the cross-tenant matrix and permission checks. HR parking owns vehicle decals.
