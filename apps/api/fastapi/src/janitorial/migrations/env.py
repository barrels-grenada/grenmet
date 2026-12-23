import os

from sqlalchemy import create_engine, text
from sqlalchemy.engine import Connection, make_url
from sqlalchemy.pool import NullPool

from alembic import context
from src import db_timeouts
from src.config import settings
from src.janitorial.config import janitorial_settings


def migrate(connection: Connection) -> None:
    actual = connection.execute(text("SELECT current_database()")).scalar_one()
    expected = context.config.attributes.get("expected_database") or os.environ.get(
        "JANITORIAL_DB_NAME",
        "janitorial_staging"
        if os.environ.get("ENVIRONMENT") == "staging"
        else "janitorial",
    )
    if actual != expected or actual in {"app", "postgres", "template0", "template1"}:
        raise RuntimeError(
            "Refusing migration outside the configured janitorial database"
        )
    connection.execute(text("SELECT pg_advisory_xact_lock(73190506)"))
    context.configure(
        connection=connection,
        target_metadata=None,
        version_table="janitorial_alembic_version",
    )
    with context.begin_transaction():
        context.run_migrations()


if context.is_offline_mode():
    raise RuntimeError("Janitorial migrations require a live database")
existing = context.config.attributes.get("connection")
if existing is not None:
    migrate(existing)
else:
    if not janitorial_settings.DATABASE_URL:
        raise RuntimeError("JANITORIAL_DATABASE_URL is required")
    url = make_url(janitorial_settings.DATABASE_URL)
    engine = create_engine(
        url.set(drivername="postgresql+psycopg"),
        poolclass=NullPool,
        connect_args=db_timeouts.sync_connect_args("migrations"),
    )
    try:
        with engine.begin() as connection:
            db_timeouts.set_migration_lock_timeout(
                connection, settings.MIGRATION_LOCK_TIMEOUT
            )
            migrate(connection)
    finally:
        engine.dispose()
