"""Rehearse the Fleet downgrade in a transaction that rolls back."""

import os

import pytest
from alembic.config import Config
from alembic.migration import MigrationContext
from alembic.operations import Operations
from alembic.script import ScriptDirectory
from sqlalchemy import inspect, text

from src.config import settings
from src.database import engine
from tests.database_target import require_owned_database


@pytest.fixture
async def fleet_vehicle_change_migration(db_async):
    await db_async.rollback()
    require_owned_database(settings.POSTGRES_DB, os.environ)
    scripts = ScriptDirectory.from_config(Config("alembic.ini"))
    revision = scripts.get_revision("fleetvehiclechange20270115")
    assert revision is not None
    with engine.connect() as connection:
        transaction = connection.begin()
        try:
            connection.execute(text("SET LOCAL lock_timeout = '5s'"))
            connection.execute(
                text(
                    "INSERT INTO org.organisation "
                    "(id, slug, name, kind, status, created_at, updated_at) VALUES "
                    "('org_fleetroll', 'fleetroll', 'Fleet Roll', 'business', 'active', now(), now())"
                )
            )
            connection.execute(
                text(
                    "INSERT INTO fleet.vehicle "
                    "(id, organisation_id, number, name, kind, home_place, status, "
                    "service_stage, licence_stage, insurance_stage) VALUES "
                    "(gen_random_uuid(), 'org_fleetroll', 'A', 'Van', 'van', 'Depot', 'in_service', 0, 0, 0)"
                )
            )
            connection.execute(
                text(
                    "INSERT INTO fleet.vehicle_event "
                    "(id, organisation_id, vehicle_id, action, recorded_by, recorded_at) "
                    "SELECT gen_random_uuid(), organisation_id, id, 'changed', gen_random_uuid(), now() "
                    "FROM fleet.vehicle WHERE organisation_id = 'org_fleetroll'"
                )
            )
            with Operations.context(MigrationContext.configure(connection)):
                yield connection, revision.module
        finally:
            transaction.rollback()


@pytest.mark.parametrize(
    ("field", "old", "new"),
    [("home_place", None, None), (None, "Depot", None), (None, None, "Garage")],
)
def test_downgrade_refuses_before_drops(
    fleet_vehicle_change_migration, field, old, new
):
    connection, migration = fleet_vehicle_change_migration
    connection.execute(
        text(
            "INSERT INTO fleet.vehicle_event "
            "(id, organisation_id, vehicle_id, action, recorded_by, recorded_at, text_field, old_text, new_text) "
            "SELECT gen_random_uuid(), organisation_id, id, 'changed', gen_random_uuid(), now(), "
            "details.field, details.old_text, details.new_text "
            "FROM fleet.vehicle CROSS JOIN "
            "(VALUES (:field, :old, :new), ('name', 'Old van', 'New van')) "
            "AS details(field, old_text, new_text) WHERE organisation_id = 'org_fleetroll'"
        ),
        {"field": field, "old": old, "new": new},
    )
    history = text(
        "SELECT id, text_field, old_text, new_text FROM fleet.vehicle_event ORDER BY id"
    )
    before = connection.execute(history).all()

    with pytest.raises(RuntimeError) as error:
        migration.downgrade()

    assert str(error.value) == "Downgrade refused. Found vehicle detail changes 2."
    assert connection.execute(history).all() == before


def test_downgrade_keeps_events_without_details(fleet_vehicle_change_migration):
    connection, migration = fleet_vehicle_change_migration
    history = text("SELECT id, action FROM fleet.vehicle_event")
    before = connection.execute(history).one()

    migration.downgrade()

    columns = inspect(connection).get_columns("vehicle_event", schema="fleet")
    assert {"text_field", "old_text", "new_text"}.isdisjoint(c["name"] for c in columns)
    assert connection.execute(history).one() == before
