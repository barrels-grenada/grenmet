"""Pin ``search_path`` on the trigger functions the schema health check lists (#2196).

Expand only: no table, trigger or row changes, and the triggers are not re-created.
All 15 functions end up pinned to exactly ``pg_catalog, pg_temp``, so neither a
temporary object nor anything created in ``public`` can stand in for a real one.

Each function body was read first. Fourteen of them only raise, or use built-ins
(``to_jsonb``, ``now``, ``current_setting``) and objects that are already
schema-qualified (``org.organisation``, ``commerce.sale``, ``hr.pay_period``), so
``ALTER FUNCTION ... SET search_path`` is enough. ``audit_entry_is_append_only``
named the ``"user"`` table without a schema; it is restated with
``CREATE OR REPLACE FUNCTION`` (same signature, return type, language and logic;
the only changes are ``public."user"`` and the pinned path). The function keeps its
identity, so ``audit_entry_append_only`` stays attached. The downgrade restores the
previous body without a setting and resets the others.

Revision ID: pinfunctionsearchpath20270111
Revises: capauditalertindex20270110
Create Date: 2027-01-11
"""

from alembic import op

revision = "pinfunctionsearchpath20270111"
down_revision = "capauditalertindex20270110"
branch_labels = None
depends_on = None

PATH = "pg_catalog, pg_temp"

FUNCTIONS = (
    "aviationmet.briefing_is_retained()",
    "aviationmet.sigmet_coordination_is_retained()",
    "aviationmet.transmission_is_append_only()",
    "commerce.price_is_append_only()",
    "commerce.sale_is_append_only()",
    "commerce.sale_line_is_append_only()",
    "commerce.sale_void_matches()",
    "events.activity_is_append_only()",
    "hr.pay_deduction_line_is_locked()",
    "hr.pay_line_is_locked()",
    "hr.payslip_is_append_only()",
    "payments.ledger_entry_is_append_only()",
    "public.baseline_audit_is_read_only()",
    "rewards.entry_is_append_only()",
)

# The function from 2027-01-05_audit_append_only.py with ``"user"`` qualified.
AUDIT_PINNED = """
        CREATE OR REPLACE FUNCTION public.audit_entry_is_append_only() RETURNS trigger AS $$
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
               AND NOT EXISTS (SELECT 1 FROM public."user" WHERE id = OLD.actor_user_id)
            THEN
              RETURN NEW;
            END IF;
          END IF;
          RAISE EXCEPTION 'audit_entry is append-only (%)', TG_OP;
        END;
        $$ LANGUAGE plpgsql
        SET search_path = pg_catalog, pg_temp;
"""

# The definition from 2027-01-05_audit_append_only.py, without a setting.
AUDIT_PREVIOUS = """
        CREATE OR REPLACE FUNCTION audit_entry_is_append_only() RETURNS trigger AS $$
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
"""


def upgrade() -> None:
    op.execute(AUDIT_PINNED)  # migration-safety: no destructive ops
    for function in FUNCTIONS:
        op.execute(f"ALTER FUNCTION {function} SET search_path = {PATH}")


def downgrade() -> None:
    for function in FUNCTIONS:
        op.execute(f"ALTER FUNCTION {function} RESET search_path")
    op.execute(AUDIT_PREVIOUS)  # migration-safety: no destructive ops
