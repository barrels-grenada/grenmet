# audit domain — agent context

**Owner:** Barrels platform (ADR-0009 core). Field-level change history for any domain.

## How it works
- Domains opt models in with `src.audit.registry.track(...)` (see `src/hr/audit.py`). The flush listener (`listener.py`) writes one `AuditEntry` per changed row **in the same transaction** as the change. The entry's organisation is the row's own `organisation_id`; for a row without one that still belongs to an organisation, pass `organisation_of` (a profile photo names the person's employer).
- The optional `track(..., skip=predicate)` evaluates each row on insert, update and delete before collecting field changes. True omits the entry. False or no rule keeps normal tracking. An exception fails the flush and rolls back the write with its history. Use a stable attribute available during flush. Camera footage uses its own permission-checked history.
- For changes outside the ORM flush, call `src.audit.service.record_change`.
- `rls_bypass.record_bypass` writes the row for one row-level security bypass (ADR-0071), on the caller's session, once per job or successful public lookup. It moved here from the kernel `src/rls_audit.py` (#2873).
- Administrator setup changes (staff setup, role permissions, product access, HR workflow settings, leave balances, catalogue and organisation imports) are written with `service.stage_setup_entry` as `audit_entry` rows: entity `setup`, entity id the person concerned (else `global`), record type the action, one sensitive `details` change (#3243). `organisation_id` is set where the change belongs to one organisation (staff, grade, policy, workflow, catalogue, leave balances) and NULL for cross-organisation ones (product access, organisation import). `SetupAudit` (`models.py`, table `baseline_audit`) is read-only: no writers remain; retiring the table needs owner approval.
- Each row records the actor's sign-in: `actor_session` (`account`/`app`) and `actor_app`. The sign-in dependency sets them with `service.set_actor_session` (per session, not reset by `set_actor`). Rows written without a sign-in dependency keep them NULL.
- The outbox worker runs all due messages on one session: `outbox.drain` puts `session.info` back before each message, so the actor is the system again and a handler that acts for a person calls `set_actor` itself.
- `service.stage_entry` adds one entry without awaiting (`record_change` wraps it). Events history uses it (`entity_type` `events.<type>`, #3243) with `action` the verb after the dot (the column holds 20 characters) and the full action in the `detail` change.
- `GET /api/v1/audit/{entity_type}/{entity_id}`: paginated, newest first; readable by anyone who may read the record. Sensitive fields return `masked: true` unless the reader holds `audit.view_sensitive`.
- `GET /api/v1/audit/admin/entries`: the global log for the admin screen (`audit.entries.read`); keyset on `(created_at, id)` desc with an opaque cursor, limit 1–200, same masking. Declared before the record route; index `ix_audit_entry_created_id`.

## Append-only in the database (#2920)
- Migration `auditappendonly20270105` adds row triggers. `audit_entry_append_only` refuses every DELETE and every UPDATE except two: a redaction (the transaction set `audit.redact_changes`, only `changes` differs, and its list of fields is the same in the same order) and the `ON DELETE SET NULL` of `actor_user_id` once that user row is gone. `baseline_audit_read_only` refuses UPDATE and DELETE on `baseline_audit` outright (retiring the table by dropping it is unaffected).
- `service.redact_changes(session, entry_id=, changes=)` is the only writer of an existing row: it switches the setting on for its one statement and off again, in the caller's transaction. Callers: account deletion (`auth.usernames.redact_audit_names`, `auth.service.redact_account_edit_audit`, `auth.service.redact_phone_audit`, `hr.account_deletion._redact_audit`) and the HR retention job (`hr.retention._scrub_audit_history`). A new redaction calls it; never set the setting anywhere else.
- The app connects as the table owner, so the trigger guards against code paths and injected statements, not a compromised owner role (which could disable it). TRUNCATE is not guarded (row triggers do not fire on it; the app never truncates).
- Tests: test cleanup lifts the trigger (`tests/conftest.py` `_APPEND_ONLY`); rehearsals of older migrations that changed audit rows use `tests/audit_triggers.audit_trigger_lifted`. Tests `tests/audit/test_append_only.py`, `tests/test_audit_append_only_migration.py`.

## Invariants
- Never re-derive access or masking client-side; the API is authoritative.
- Audit rows are never edited or removed; a correction is a new row. The only exception is a redaction through `service.redact_changes`.
- Don't write audit rows in a separate transaction — history must commit or roll back with the change.
- Register sensitive fields explicitly when tracking a model.
- Masking is a **read-time** rule (`service.list_history`): a change is masked when its stored `sensitive` flag is true **or** `registry.sensitive_fields(record_type)` lists the field now. Marking a field sensitive later therefore masks history already written, with no data migration. Never rely on the stored flag alone to hide a value.

## Tests
`tests/audit/test_audit.py`, `tests/audit/test_append_only.py`.

## Related
`docs/api/contracts.md` → Change history and notifications; gaa-admin `components/audit/record-history.tsx`; ADR-0014 (AI execution records extend this).
