"""Station aerodrome identifier (#632).

Additive on the eRegister chain only. ``aerodrome_icao`` is the ICAO location
indicator the METAR the register builds for a station carries (previously fixed at
TGPY in code). Nullable: a station without one uses the default TGPY. 78958 is
seeded with TGPY (Maurice Bishop International).

The downgrade drops the column; nothing else refers to it.
"""

from alembic import op

revision = "eregister_0010"
down_revision = "eregister_0009"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        "ALTER TABLE observations.stations ADD COLUMN aerodrome_icao text"
        " CONSTRAINT stations_aerodrome_icao_format CHECK (aerodrome_icao ~ '^[A-Z]{4}$')"
    )
    op.execute(
        "UPDATE observations.stations SET aerodrome_icao = 'TGPY'"
        " WHERE station_id = '78958'"
    )


def downgrade() -> None:
    op.execute("ALTER TABLE observations.stations DROP COLUMN aerodrome_icao")
