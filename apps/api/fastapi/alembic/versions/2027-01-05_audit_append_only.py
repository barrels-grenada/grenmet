"""Refuse UPDATE and DELETE on the audit tables at the database level (#2920).

Additive only: two trigger functions and two row triggers; no column or row
changes. Same pattern as ``commerce.sale`` (``commercesales20261204``) and the
payroll refresh exception (``hr.pay_deduction_line_is_locked``).

``audit_entry`` refuses DELETE always, and UPDATE except in two narrow cases:

* Redaction: ``audit.service.redact_changes`` sets the transaction-local
  ``audit.redact_changes`` setting and rewrites the values inside ``changes`` only.
  Every other column, and the list of changed fields, must stay the same.
* Erasure of an actor's account: ``actor_user_id`` is ``ON DELETE SET NULL``, so a
  hard delete of a ``user`` row clears the link. That update may change
  ``actor_user_id`` to NULL only, and only once the user row is gone.

``baseline_audit`` has no writers since #3243, so it refuses both outright.
Retiring the table later is unaffected: a dropped table takes its trigger with it.

The application connects as the table owner, so this guards against code paths
and injected statements, not against an owner that disables the trigger.

Revision ID: auditappendonly20270105
Revises: scopedorgwide20270104
Create Date: 2027-01-05
"""

from alembic import op

revision = "auditappendonly20270105"
down_revision = "scopedorgwide20270104"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        """
        CREATE FUNCTION audit_entry_is_append_only() RETURNS trigger AS $$
        BEGIN
          IF TG_OP = 'UPDATE' THEN
            -- Redaction: only values inside changes, same fields in the same order,
            -- and only in a transaction that asked for it (audit.redact_changes).
            IF COALESCE(current_setting('audit.redact_changes', true), '') = 'on'
               AND (to_jsonb(NEW) - 'changes') = (to_jsonb(OLD) - 'changes')
               AND ARRAY(SELECT c ->> 'field' FROM json_array_elements(NEW.changes) c)
                   IS NOT DISTINCT FROM
                   ARRAY(SELECT c ->> 'field' FROM json_array_elements(OLD.changes) c)
            THEN
              RETURN NEW;
            END IF;
            -- ON DELETE SET NULL from an erased account: the link only, and only
            -- once the user row is gone.
            IF NEW.actor_user_id IS NULL
               AND OLD.actor_user_id IS NOT NULL
               AND (to_jsonb(NEW) - 'actor_user_id') = (to_jsonb(OLD) - 'actor_user_id')
               AND NOT EXISTS (SELECT 1 FROM "user" WHERE id = OLD.actor_user_id)
            THEN
              RETURN NEW;
            END IF;
          END IF;
          RAISE EXCEPTION 'audit_entry is append-only (%)', TG_OP;
        END;
        $$ LANGUAGE plpgsql;
        CREATE TRIGGER audit_entry_append_only
          BEFORE UPDATE OR DELETE ON audit_entry
          FOR EACH ROW EXECUTE FUNCTION audit_entry_is_append_only();
        """
    )
    op.execute(
        """
        CREATE FUNCTION baseline_audit_is_read_only() RETURNS trigger AS $$
        BEGIN
          RAISE EXCEPTION 'baseline_audit is read-only (%)', TG_OP;
        END;
        $$ LANGUAGE plpgsql;
        CREATE TRIGGER baseline_audit_read_only
          BEFORE UPDATE OR DELETE ON baseline_audit
          FOR EACH ROW EXECUTE FUNCTION baseline_audit_is_read_only();
        """
    )


def downgrade() -> None:
    op.execute("DROP TRIGGER baseline_audit_read_only ON baseline_audit")
    op.execute("DROP FUNCTION baseline_audit_is_read_only()")
    op.execute("DROP TRIGGER audit_entry_append_only ON audit_entry")
    op.execute("DROP FUNCTION audit_entry_is_append_only()")
