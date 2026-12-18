# audit domain — agent context

**Owner:** Barrels platform (ADR-0009 core). Field-level change history for any domain.

## How it works
- Domains opt models in with `src.audit.registry.track(...)` (see `src/hr/audit.py`). The flush listener (`listener.py`) writes one `AuditEntry` per changed row **in the same transaction** as the change.
- For changes outside the ORM flush, call `src.audit.service.record_change`.
- `rls_bypass.record_bypass` writes the row for one row-level security bypass (ADR-0071), on the caller's session, once per job or successful public lookup. It moved here from the kernel `src/rls_audit.py` (#2873).
- Administrator setup changes (staff setup, role permissions, product access, HR workflow settings, leave balances, catalogue and organisation imports) are written with `service.stage_setup_entry` as `audit_entry` rows: entity `setup`, entity id the person concerned (else `global`), record type the action, one sensitive `details` change (#3243). `organisation_id` is set where the change belongs to one organisation (staff, grade, policy, workflow, catalogue, leave balances) and NULL for cross-organisation ones (product access, organisation import). The old `baseline_audit` table (model `SetupAudit`) is gone: its rows were copied into `audit_entry` and the table dropped (#3916).
- Each row records the actor's sign-in: `actor_session` (`account`/`app`) and `actor_app`. The sign-in dependency sets them with `service.set_actor_session` (per session, not reset by `set_actor`). Rows written without a sign-in dependency keep them NULL.
- `service.stage_entry` adds one entry without awaiting (`record_change` wraps it). Events history uses it (`entity_type` `events.<type>`, #3243) with `action` the verb after the dot (the column holds 20 characters) and the full action in the `detail` change.
- `GET /api/v1/audit/{entity_type}/{entity_id}`: paginated, newest first; readable by anyone who may read the record. Sensitive fields return `masked: true` unless the reader holds `audit.view_sensitive`.
- `GET /api/v1/audit/admin/entries`: the global log for the admin screen (`audit.entries.read`); keyset on `(created_at, id)` desc with an opaque cursor, limit 1–200, same masking. Declared before the record route; index `ix_audit_entry_created_id`.

## Invariants
- Never re-derive access or masking client-side; the API is authoritative.
- Don't write audit rows in a separate transaction — history must commit or roll back with the change.
- Register sensitive fields explicitly when tracking a model.
- Masking is a **read-time** rule (`service.list_history`): a change is masked when its stored `sensitive` flag is true **or** `registry.sensitive_fields(record_type)` lists the field now. Marking a field sensitive later therefore masks history already written, with no data migration. Never rely on the stored flag alone to hide a value.

## Tests
`tests/audit/test_audit.py`.

## Related
`docs/api/contracts.md` → Change history and notifications; gaa-admin `components/audit/record-history.tsx`; ADR-0014 (AI execution records extend this).
