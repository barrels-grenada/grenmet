"""Pin ``search_path`` on the trigger functions the schema health check lists (#2196).

Expand only: ``ALTER FUNCTION ... SET search_path`` on 15 existing functions. No
function body, table, trigger or row changes. The downgrade resets the setting.

Each function was read before its path was chosen:

* Functions that name no table, type or function without a schema (they only
  raise, or use built-ins such as ``to_jsonb``, ``now`` and ``current_setting``)
  get ``pg_catalog, pg_temp``. The commerce functions read ``org.organisation``
  and ``commerce.sale``, the payroll functions ``hr.pay_period``: all already
  schema-qualified.
* ``audit_entry_is_append_only`` reads the ``"user"`` table without a schema; it
  lives in ``public``, so that function gets ``pg_catalog, public, pg_temp``.

``pg_catalog`` comes first and ``pg_temp`` last, so a temporary object can never
stand in for a real one.

Revision ID: pinfunctionsearchpath20270111
Revises: capauditalertindex20270110
Create Date: 2027-01-11
"""

from alembic import op

revision = "pinfunctionsearchpath20270111"
down_revision = "capauditalertindex20270110"
branch_labels = None
depends_on = None

_BUILT_INS_ONLY = "pg_catalog, pg_temp"
_WITH_PUBLIC = "pg_catalog, public, pg_temp"

FUNCTIONS = (
    ("aviationmet.briefing_is_retained()", _BUILT_INS_ONLY),
    ("aviationmet.sigmet_coordination_is_retained()", _BUILT_INS_ONLY),
    ("aviationmet.transmission_is_append_only()", _BUILT_INS_ONLY),
    ("commerce.price_is_append_only()", _BUILT_INS_ONLY),
    ("commerce.sale_is_append_only()", _BUILT_INS_ONLY),
    ("commerce.sale_line_is_append_only()", _BUILT_INS_ONLY),
    ("commerce.sale_void_matches()", _BUILT_INS_ONLY),
    ("events.activity_is_append_only()", _BUILT_INS_ONLY),
    ("hr.pay_deduction_line_is_locked()", _BUILT_INS_ONLY),
    ("hr.pay_line_is_locked()", _BUILT_INS_ONLY),
    ("hr.payslip_is_append_only()", _BUILT_INS_ONLY),
    ("payments.ledger_entry_is_append_only()", _BUILT_INS_ONLY),
    ("public.audit_entry_is_append_only()", _WITH_PUBLIC),
    ("public.baseline_audit_is_read_only()", _BUILT_INS_ONLY),
    ("rewards.entry_is_append_only()", _BUILT_INS_ONLY),
)


def upgrade() -> None:
    for function, path in FUNCTIONS:
        op.execute(f"ALTER FUNCTION {function} SET search_path = {path}")


def downgrade() -> None:
    for function, _path in FUNCTIONS:
        op.execute(f"ALTER FUNCTION {function} RESET search_path")
