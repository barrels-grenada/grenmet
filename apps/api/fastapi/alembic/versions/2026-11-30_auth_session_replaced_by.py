"""Auth sessions: the session that replaced a rotated secret (issue #2193).

Additive, one nullable column on ``session``:

- ``session.replaced_by_id``: the session that rotation created from this one. The
  old row is revoked, so the column is what lets a replay of its secret, after the
  grace window, find the chain's live end and end it. Rows from before the column
  stay NULL: their replay keeps the plain 401.

A self-reference with ON DELETE SET NULL, so deleting a session never blocks on, or
breaks, the row that points at it. The foreign key is added NOT VALID under a 5 s lock
timeout and validated after that transaction commits (``autocommit_block``), so the
scan holds only SHARE UPDATE EXCLUSIVE. The index is built CONCURRENTLY for the same
reason: sessions are written on every sign-in and refresh. Every step skips what
exists, and an invalid index left by an interrupted build is rebuilt, so a failed
deploy can run again. The previous release ignores the column, so rotations it makes
during a rolling deploy simply have no successor link.

The downgrade drops the index, the constraint and the column. Replay detection then
reverts to the plain 401 and nothing else changes.

Revision ID: authsessionreuse20261130
Revises: paymentsrefundfull20261201
"""

from alembic import op
from src.migration_indexes import repair_invalid_index

revision = "authsessionreuse20261130"
down_revision = "paymentsrefundfull20261201"
branch_labels = None
depends_on = None

_TABLE = "session"
_COLUMN = "replaced_by_id"
#: Final names: the metadata convention's ``fk`` and ``ix`` patterns for the model.
_CONSTRAINT = "session_replaced_by_id_fkey"
_INDEX = "session_replaced_by_id_idx"


def upgrade() -> None:
    # Re-runnable: a failed VALIDATE (its lock timeout) leaves the column and the NOT
    # VALID constraint committed with the revision unstamped, so each step below skips
    # what already exists.
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.execute(
        'ALTER TABLE "session" ADD COLUMN IF NOT EXISTS replaced_by_id uuid NULL'
    )
    op.execute(
        """
        DO $do$
        BEGIN
            IF NOT EXISTS (
                SELECT 1 FROM pg_constraint
                WHERE conname = 'session_replaced_by_id_fkey'
                  AND conrelid = 'public.session'::regclass
            ) THEN
                ALTER TABLE "session"
                    ADD CONSTRAINT session_replaced_by_id_fkey
                    FOREIGN KEY (replaced_by_id) REFERENCES "session" (id)
                    ON DELETE SET NULL NOT VALID;
            END IF;
        END
        $do$
        """
    )
    # Commits the ALTER TABLE above first, so the validation scan runs without its lock.
    with op.get_context().autocommit_block():
        op.execute("SET lock_timeout = '5s'")
        try:
            op.execute(f'ALTER TABLE "session" VALIDATE CONSTRAINT {_CONSTRAINT}')
        finally:
            op.execute("RESET lock_timeout")
        # CREATE INDEX CONCURRENTLY cannot run inside a transaction block either.
        # An INVALID index is rebuilt after clearing failed rebuilds' *_ccnew leftovers.
        repair_invalid_index(
            op.get_bind(), _TABLE, _INDEX
        )  # migration-safety: no destructive ops
        op.create_index(
            _INDEX,
            _TABLE,
            [_COLUMN],
            postgresql_concurrently=True,
            if_not_exists=True,
        )


def downgrade() -> None:
    op.drop_index(_INDEX, table_name=_TABLE, if_exists=True)
    op.execute(f'ALTER TABLE "session" DROP CONSTRAINT IF EXISTS {_CONSTRAINT}')
    op.drop_column(_TABLE, _COLUMN)
