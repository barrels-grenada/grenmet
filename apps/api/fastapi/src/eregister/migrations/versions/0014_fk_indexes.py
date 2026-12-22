"""Index two unindexed foreign keys on the eRegister chain (#2196).

Additive: two plain b-tree indexes. ``awc_crosscheck.gms_observation_id`` points at
``register_observations`` and the table gains a row per station and hour, so a delete
or key change on an observation would scan it. ``observations.qc_limits.station_id``
points at ``observations.stations`` and ``qc_limits.py`` filters on it
(``station_id IS NULL OR station_id = :station``).

``register_observations.supersedes_id`` needs nothing: ``register_observations_supersedes_idx``
(0004) is partial on ``supersedes_id IS NOT NULL``, and the foreign key's lookup
(``supersedes_id = $1``) can use it.
"""

from alembic import op

revision = "eregister_0014"
down_revision = "eregister_0013"
branch_labels = None
depends_on = None


# A write transaction held open on either table would otherwise hang the deploy, with
# later writes queued behind this statement's lock request. A timeout raises the lock
# error the deploy script already retries on. env.py runs the chain in one transaction,
# so SET LOCAL holds for every statement below.


def upgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.execute(  # migration-safety: one row per station and hour of AWC comparison, a few thousand a year, so the build is instant
        "CREATE INDEX awc_crosscheck_gms_observation_idx"
        " ON awc_crosscheck (gms_observation_id)"
    )
    op.execute(  # migration-safety: one row per station and element of QC thresholds, a few hundred at most
        "CREATE INDEX qc_limits_station_idx ON observations.qc_limits (station_id)"
    )


def downgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.execute("DROP INDEX observations.qc_limits_station_idx")
    op.execute("DROP INDEX awc_crosscheck_gms_observation_idx")
