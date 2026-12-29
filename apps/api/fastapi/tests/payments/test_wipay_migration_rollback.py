"""Rolling back the WiPay migrations with WiPay data present (#1671 item 4).

Rollback practice (docs/releases/v1.16.0.md, docs/operations/release-runbook.md): a
rollback keeps recorded work. The WiPay downgrades therefore refuse, before any DDL,
while WiPay payments, WiPay ledger rows, WiPay merchant accounts or a booking payment
link exist, and say what they found. With none of that data a rollback still runs and
restores the narrower provider checks.

The rehearsal runs inside a transaction that is rolled back, as the other payments
migration tests do.
"""

import os
import uuid

import pytest
from alembic.config import Config
from alembic.migration import MigrationContext
from alembic.operations import Operations
from alembic.script import ScriptDirectory
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError

from src.config import settings
from src.database import engine
from tests.database_target import require_owned_database
from tests.migration_rehearsal import history_turn

TARGET = "paymentswipay20261121"
PIN = "paymentswipaypin20261129"
ORG = "org_wipayroll"
INTENT_WIPAY = "00000000-0000-0000-0000-0000000000b1"


@pytest.fixture
async def before_wipay(db_async):
    """The database as it was before the WiPay migrations: every newer revision is
    downgraded (the destructive downgrades here refuse only with WiPay data, which the
    test database does not hold yet), then the test applies what it needs."""
    await db_async.rollback()
    require_owned_database(settings.POSTGRES_DB, os.environ)
    scripts = ScriptDirectory.from_config(Config("alembic.ini"))
    target = scripts.get_revision(TARGET)
    assert target is not None
    with history_turn(), engine.connect() as connection:
        transaction = connection.begin()
        try:
            connection.execute(text("SET LOCAL lock_timeout = '5s'"))
            connection.execute(text("SET LOCAL statement_timeout = '30s'"))
            context = MigrationContext.configure(connection)
            with Operations.context(context):
                for revision in scripts.iterate_revisions(
                    context.get_current_heads(), target.down_revision
                ):
                    revision.module.downgrade()
                yield connection, scripts
        finally:
            transaction.rollback()


def _insert_org(connection) -> None:
    connection.execute(
        text(
            "INSERT INTO org.organisation (id, slug, name, kind, status, created_at, "
            "updated_at) VALUES (:id, 'wipayroll', 'WiPay Roll', 'business', 'active', "
            "now(), now())"
        ),
        {"id": ORG},
    )


def _insert_intent(connection, intent_id: str, provider: str) -> None:
    connection.execute(
        text(
            "INSERT INTO payments.intent (id, organisation_id, amount_minor, currency, "
            "status, provider, source_type, idempotency_key, created_at, updated_at) "
            "VALUES (:id, :org, 500, 'XCD', 'succeeded', :provider, 'shop.sale', "
            ":key, now(), now())"
        ),
        {"id": intent_id, "org": ORG, "provider": provider, "key": f"key-{intent_id}"},
    )


def _count(connection, sql: str) -> int:
    return int(connection.execute(text(sql)).scalar_one())


def _provider_check_allows(connection, provider: str) -> bool:
    """Whether the intent provider check accepts ``provider`` (inside a savepoint)."""
    savepoint = connection.begin_nested()
    try:
        connection.execute(
            text(
                "INSERT INTO payments.intent (id, organisation_id, amount_minor, "
                "currency, status, provider, source_type, idempotency_key, created_at, "
                "updated_at) VALUES (:id, :org, 1, 'XCD', 'succeeded', :provider, "
                "'shop.sale', :key, now(), now())"
            ),
            {
                "id": str(uuid.uuid4()),
                "org": ORG,
                "provider": provider,
                "key": f"probe-{uuid.uuid4()}",
            },
        )
        return True
    except DBAPIError:
        return False
    finally:
        savepoint.rollback()


def test_upgrade_runs_with_a_stripe_payment_present_and_then_a_wipay_one(
    before_wipay,
):
    connection, scripts = before_wipay
    wipay = scripts.get_revision(TARGET).module
    pin = scripts.get_revision(PIN).module
    _insert_org(connection)
    _insert_intent(connection, str(uuid.uuid4()), "stripe")

    wipay.upgrade()
    pin.upgrade()

    assert _provider_check_allows(connection, "wipay")
    # The pin's new column is set for every existing row (NULL: never verified).
    assert _count(connection, "SELECT count(*) FROM payments.intent") == 1


def test_upgrade_runs_with_a_wipay_payment_present(before_wipay):
    connection, scripts = before_wipay
    wipay = scripts.get_revision(TARGET).module
    pin = scripts.get_revision(PIN).module
    _insert_org(connection)
    wipay.upgrade()
    _insert_intent(connection, INTENT_WIPAY, "wipay")

    pin.upgrade()

    assert (
        _count(
            connection, "SELECT count(*) FROM payments.intent WHERE provider = 'wipay'"
        )
        == 1
    )


def test_downgrade_refuses_with_a_wipay_payment_and_changes_nothing(before_wipay):
    connection, scripts = before_wipay
    wipay = scripts.get_revision(TARGET).module
    _insert_org(connection)
    wipay.upgrade()
    _insert_intent(connection, INTENT_WIPAY, "wipay")

    with pytest.raises(RuntimeError, match="WiPay payments 1"):
        wipay.downgrade()

    assert (
        _count(
            connection, "SELECT count(*) FROM payments.intent WHERE provider = 'wipay'"
        )
        == 1
    )
    assert _provider_check_allows(connection, "wipay")


def test_pin_downgrade_refuses_with_a_wipay_payment(before_wipay):
    connection, scripts = before_wipay
    wipay = scripts.get_revision(TARGET).module
    pin = scripts.get_revision(PIN).module
    _insert_org(connection)
    wipay.upgrade()
    pin.upgrade()
    _insert_intent(connection, INTENT_WIPAY, "wipay")

    with pytest.raises(RuntimeError, match="WiPay payments 1"):
        pin.downgrade()

    assert _count(connection, "SELECT count(*) FROM payments.intent") == 1


def test_downgrade_refuses_with_a_merchant_account_and_changes_nothing(before_wipay):
    connection, scripts = before_wipay
    wipay = scripts.get_revision(TARGET).module
    _insert_org(connection)
    wipay.upgrade()
    connection.execute(
        text(
            "INSERT INTO payments.merchant_account (id, organisation_id, provider, "
            "environment, enabled, credentials_encrypted, created_at, updated_at) "
            "VALUES (gen_random_uuid(), :org, 'wipay', 'sandbox', true, 'ciphertext', "
            "now(), now())"
        ),
        {"org": ORG},
    )

    with pytest.raises(RuntimeError, match="WiPay merchant accounts 1"):
        wipay.downgrade()

    assert _count(connection, "SELECT count(*) FROM payments.merchant_account") == 1


def test_downgrade_refuses_with_a_booking_payment_link(before_wipay):
    connection, scripts = before_wipay
    wipay = scripts.get_revision(TARGET).module
    _insert_org(connection)
    wipay.upgrade()
    connection.execute(
        text(
            "INSERT INTO bookings.profile (id, organisation_id, public_slug, "
            "display_name, enabled, timezone, currency, slot_step_min, lead_time_min, "
            "horizon_days, cancel_cutoff_hours, requires_confirmation, "
            "deposit_payment_link, created_at, updated_at) VALUES (gen_random_uuid(), "
            ":org, 'wipayroll', 'WiPay Roll', false, 'America/Grenada', 'XCD', 30, 120, "
            "60, 24, false, 'https://wipayfinancial.com/pay', now(), now())"
        ),
        {"org": ORG},
    )

    with pytest.raises(RuntimeError, match="booking payment links 1"):
        wipay.downgrade()

    assert (
        _count(
            connection,
            "SELECT count(*) FROM bookings.profile WHERE deposit_payment_link IS NOT NULL",
        )
        == 1
    )


def test_downgrade_runs_and_restores_the_narrower_checks_without_wipay_data(
    before_wipay,
):
    connection, scripts = before_wipay
    wipay = scripts.get_revision(TARGET).module
    pin = scripts.get_revision(PIN).module
    _insert_org(connection)
    wipay.upgrade()
    pin.upgrade()
    _insert_intent(connection, str(uuid.uuid4()), "stripe")

    pin.downgrade()
    wipay.downgrade()

    assert not _provider_check_allows(connection, "wipay")
    assert _count(connection, "SELECT count(*) FROM payments.intent") == 1
