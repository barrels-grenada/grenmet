"""Grant the Rewards and Contacts member bundles to every existing member (#4346).

The Rewards organisation views and the Contacts reads were open to any signed-in member
of an entitled organisation. They now need small keys (``rewards.<view>.read``,
``contacts.contacts.read``, ``contacts.consents.read``), held by the default bundles
``rewards-member`` and ``contacts-member``. So that nobody loses access on deploy, this
grants each bundle to every active member of each organisation that holds the product.
New members get them when they join (``grants.ensure_default_grants``). Idempotent: a
member who has ever had the bundle, even a revoked one, is skipped. The downgrade
deletes the live grants with no granter, and keeps a row an admin revoked. The Bookings
customer list key joins the existing ``bookings-member`` bundle, which needs no data
change.

Revision ID: memberreadgrants20270106
Revises: auditappendonly20270105
"""

import sqlalchemy as sa

from alembic import op

revision = "memberreadgrants20270106"
down_revision = "auditappendonly20270105"
branch_labels = None
depends_on = None

BUNDLES = (("rewards", "rewards-member"), ("contacts", "contacts-member"))


def upgrade() -> None:
    for app_key, role_key in BUNDLES:
        op.execute(
            sa.text(
                """
                INSERT INTO org.membership_grant
                    (id, membership_id, organisation_id, role_key, granted_at)
                SELECT 'grant_' || substr(md5(random()::text || clock_timestamp()::text || m.id), 1, 16),
                       m.id, m.organisation_id, CAST(:role_key AS varchar), NOW()
                FROM org.membership m
                JOIN org.organisation_app a
                  ON a.organisation_id = m.organisation_id
                 AND a.app_key = :app_key AND a.enabled
                WHERE m.status = 'active'
                  AND NOT EXISTS (
                      SELECT 1 FROM org.membership_grant g
                      WHERE g.membership_id = m.id AND g.role_key = :role_key
                  )
                ON CONFLICT DO NOTHING
                """
            ).bindparams(role_key=role_key, app_key=app_key)
        )


def downgrade() -> None:
    for _app_key, role_key in BUNDLES:
        op.execute(
            sa.text(
                """
                DELETE FROM org.membership_grant
                WHERE role_key = :role_key AND granted_by IS NULL AND revoked_at IS NULL
                """
            ).bindparams(role_key=role_key)
        )
