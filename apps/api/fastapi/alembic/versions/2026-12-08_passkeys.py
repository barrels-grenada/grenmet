"""Passkeys (ADR-0082, #3092).

Additive: one new table and four nullable columns on ``session``.

- ``passkey_credential``: one row per passkey (credential id, public key, sign count,
  transports, backup flags, AAGUID, nickname, user handle, timestamps). Account
  deletion and ``revoke_access_material`` delete the rows.
- ``session.mfa_method`` ("totp" or "passkey"), ``session.mfa_credential_id`` and
  ``session.step_up_credential_id`` and ``session.sign_in_credential_id``: which passkey gave each stamp, so removing a
  passkey clears exactly the sessions it verified. Every existing row is NULL.

Re-runnable: the table, its index and the columns commit before the concurrent index
builds, and a failed build (its lock timeout) leaves the revision unstamped, so each
step skips what exists and an invalid index is rebuilt with REINDEX CONCURRENTLY, as
in ``2026-11-30_auth_session_replaced_by.py``.

The downgrade drops the columns and the table and nothing else.

Revision ID: passkeys20261208
Revises: authsessionprivileged20261209
"""

import sqlalchemy as sa

from alembic import op

_VALID_CHECK = sa.text(
    "SELECT i.indisvalid FROM pg_index i "
    "JOIN pg_class c ON c.oid = i.indexrelid "
    "WHERE c.relname = :name"
)

revision = "passkeys20261208"
down_revision = "authsessionprivileged20261209"
_SESSION_INDEXES = (
    ("session_sign_in_credential_id_idx", "sign_in_credential_id"),
    ("session_mfa_credential_id_idx", "mfa_credential_id"),
    ("session_step_up_credential_id_idx", "step_up_credential_id"),
)

_SESSION_COLUMNS = (
    ("mfa_method", sa.String(20)),
    ("mfa_credential_id", sa.Uuid()),
    ("step_up_credential_id", sa.Uuid()),
    ("sign_in_credential_id", sa.Uuid()),
)

branch_labels = None
depends_on = None


def upgrade() -> None:
    inspector = sa.inspect(op.get_bind())
    if not inspector.has_table("passkey_credential"):
        _create_credential_table()  # migration-safety: no destructive ops
    elif "passkey_credential_user_id_idx" not in {
        index["name"] for index in inspector.get_indexes("passkey_credential")
    }:
        _create_credential_index()  # migration-safety: no destructive ops
    existing = {column["name"] for column in inspector.get_columns("session")}
    for name, column_type in _SESSION_COLUMNS:
        if name not in existing:
            op.add_column("session", sa.Column(name, column_type, nullable=True))
    # Built after the column additions commit, and concurrently, so reads and writes of
    # the session table never wait on an index build. CREATE INDEX CONCURRENTLY cannot
    # run inside a transaction block.
    with op.get_context().autocommit_block():
        bind = op.get_bind()
        for index, column in _SESSION_INDEXES:
            if bind.scalar(_VALID_CHECK, {"name": index}) is False:
                op.execute(f"REINDEX INDEX CONCURRENTLY {index}")
            op.create_index(
                index,
                "session",
                [column],
                unique=False,
                postgresql_concurrently=True,
                if_not_exists=True,
            )


def _create_credential_table() -> None:
    op.create_table(
        "passkey_credential",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("credential_id", sa.LargeBinary(), nullable=False),
        sa.Column("public_key", sa.LargeBinary(), nullable=False),
        sa.Column("sign_count", sa.BigInteger(), nullable=False),
        sa.Column("transports", sa.JSON(), nullable=False),
        sa.Column("backup_eligible", sa.Boolean(), nullable=False),
        sa.Column("backup_state", sa.Boolean(), nullable=False),
        sa.Column("aaguid", sa.Uuid(), nullable=True),
        sa.Column("authenticator_name", sa.String(length=100), nullable=False),
        sa.Column("user_handle", sa.LargeBinary(), nullable=False),
        sa.Column("nickname", sa.String(length=60), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("last_used_at", sa.DateTime(), nullable=False),
        sa.Column("disabled_at", sa.DateTime(), nullable=True),
        sa.Column("tolerance_used", sa.Boolean(), nullable=False),
        sa.ForeignKeyConstraint(["user_id"], ["user.id"]),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("credential_id"),
    )
    _create_credential_index()


def _create_credential_index() -> None:
    op.create_index(
        "passkey_credential_user_id_idx",
        "passkey_credential",
        ["user_id"],
        unique=False,
    )


def downgrade() -> None:
    for index, _column in _SESSION_INDEXES:
        op.drop_index(index, table_name="session", if_exists=True)
    op.drop_column("session", "sign_in_credential_id")
    op.drop_column("session", "step_up_credential_id")
    op.drop_column("session", "mfa_credential_id")
    op.drop_column("session", "mfa_method")
    op.drop_index("passkey_credential_user_id_idx", table_name="passkey_credential")
    op.drop_table("passkey_credential")
