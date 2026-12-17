"""One key per weather authoring action (#3424 B1).

Drafting, publishing and withdrawing a product, starting a tropical system and the
two NHC operator actions were gated only by the grade policy (``product_access``).
They now also need their own key; the grade policy stays required. So nobody loses
access, each new key is copied to every role held by anyone who passes the grade
policy today (a superuser holds every key implicitly). The grade policy still gates
every route, so a role that gains a key by this copy lets nobody author who could
not before. Role seeding never adds a key to a role that already exists, hence this
data migration. Additive; re-running is harmless.

Revision ID: wxproductactions20261217
Revises: earthquake20261231
"""

import json
import uuid

import sqlalchemy as sa

from alembic import op

revision = "wxproductactions20261217"
down_revision = "earthquake20261231"
branch_labels = None
depends_on = None

# (key, description)
NEW_KEYS = (
    (
        "wxproducts.products.draft",
        "Save a weather product or aviation draft (access to the product kind is also needed)",
    ),
    (
        "wxproducts.products.publish",
        "Publish a weather product (access to the product kind is also needed)",
    ),
    (
        "wxproducts.products.withdraw",
        "Withdraw a published weather product (access to the product kind is also needed)",
    ),
    (
        "wxproducts.systems.create",
        "Start tracking a tropical system by hand (outlook access is also needed)",
    ),
    (
        "nhc.pulls.create",
        "Queue an on-demand pull of the latest NHC guidance (product access to a tropical or marine kind is also needed)",
    ),
    (
        "nhc.points.sample",
        "Queue nearest-cell sampling of an NHC grid at a point (product access to a tropical or marine kind is also needed)",
    ),
)

# Mirror of ``baseline.product_access``: a kind with no saved policy row uses these.
PRODUCT_KIND_COUNT = 16
DEFAULT_GRADES = ("GMS_MANAGER", "GMS_ASSISTANT_MANAGER", "GMS_SENIOR_TECH")
GMS_DEPARTMENT_IDS = ("gms", "meteorological_department")


def _policy_grades(connection: sa.Connection) -> list[str]:
    """Every grade id that any product kind lets author today."""
    saved = connection.execute(
        sa.text("SELECT kind, grade_ids FROM product_access_policy")
    ).all()
    grades: set[str] = set()
    for _kind, grade_ids in saved:
        grades.update(
            json.loads(grade_ids) if isinstance(grade_ids, str) else grade_ids
        )
    if len(saved) < PRODUCT_KIND_COUNT:
        grades.update(DEFAULT_GRADES)
    return sorted(grades)


def upgrade() -> None:
    connection = op.get_bind()
    for key, description in NEW_KEYS:
        op.execute(
            sa.text(
                """
                INSERT INTO permission (
                    id, key, action, entity, access, description, created_at, updated_at
                )
                VALUES (
                    CAST(:id AS uuid), :key, :action, :entity, 'any',
                    :description, NOW(), NOW()
                )
                ON CONFLICT (key) DO NOTHING
                """
            ).bindparams(
                id=str(uuid.uuid4()),
                key=key,
                action=key.rsplit(".", 1)[1],
                entity=key.rsplit(".", 1)[0],
                description=description,
            )
        )
    grades = _policy_grades(connection)
    if not grades:
        return
    # A superset of today's authors: any account with an employment record in a GMS
    # department at a listed grade, whatever its status. The grade policy still gates
    # each route, so a wider copy of the key adds no access.
    for key, _description in NEW_KEYS:
        op.execute(
            sa.text(
                """
                INSERT INTO role_permission (role_id, permission_id)
                SELECT DISTINCT assignment.role_id, new_permission.id
                FROM user_role_assignment AS assignment
                JOIN hr.employment_record AS employment
                    ON employment.user_id = assignment.user_id
                JOIN permission AS new_permission ON new_permission.key = :key
                WHERE employment.department_id = ANY(:departments)
                    AND employment.grade_id = ANY(:grades)
                ON CONFLICT DO NOTHING
                """
            ).bindparams(
                sa.bindparam("key", key),
                sa.bindparam("departments", list(GMS_DEPARTMENT_IDS)),
                sa.bindparam("grades", grades),
            )
        )


def downgrade() -> None:
    for key, _description in NEW_KEYS:
        op.execute(
            sa.text(
                """
                DELETE FROM role_permission
                WHERE permission_id IN (SELECT id FROM permission WHERE key = :key)
                """
            ).bindparams(key=key)
        )
