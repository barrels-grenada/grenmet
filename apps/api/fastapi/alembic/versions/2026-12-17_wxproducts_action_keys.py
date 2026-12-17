"""One key per weather authoring action (#3424 B1).

Drafting, publishing and withdrawing a product, starting a tropical system and the
two NHC operator actions were gated only by the grade policy (``product_access``).
They now also need their own key; the grade policy stays required.

So nobody loses access, the keys go to a dedicated role, ``gms-forecast-author``,
assigned (organisation-wide, with a plain ``user_role`` link) to exactly the people
who may author today: an active account with a live staff credential and live GMS
employment at a grade that some product kind lets author. No ``staff`` or other
shared role is touched, and a person whose employment has ended gets nothing.
Superusers hold every key implicitly. Role seeding never adds a key to a role that
already exists, hence this data migration. Additive; re-running is harmless.

Revision ID: wxproductactions20261217
Revises: earthquake20261231
"""

import json
import uuid
from datetime import datetime
from zoneinfo import ZoneInfo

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
PRODUCT_KINDS = (
    "aviation",
    "morning",
    "midday",
    "evening",
    "outlook",
    "marine-forecast",
    "climate-bulletin",
    "cyclone",
    "marine",
    "flood",
    "thunderstorm",
    "wind",
    "heat",
    "dust",
    "coastal",
    "tsunami",
)
DEFAULT_GRADES = ("GMS_MANAGER", "GMS_ASSISTANT_MANAGER", "GMS_SENIOR_TECH")
GMS_DEPARTMENT_IDS = ("gms", "meteorological_department")
ROLE_NAME = "gms-forecast-author"
ROLE_DESCRIPTION = (
    "GMS forecast author: drafts, publishes and withdraws weather products, starts "
    "tropical systems and runs NHC pulls and point sampling (grade access is also needed)"
)


def _policy_grades(connection: sa.Connection) -> list[str]:
    """Every grade id that any product kind lets author today."""
    saved = connection.execute(
        sa.text("SELECT kind, grade_ids FROM product_access_policy")
    ).all()
    grades: set[str] = set()
    for kind, grade_ids in saved:
        # A row for a kind that no longer exists decides nothing.
        if kind in PRODUCT_KINDS:
            grades.update(
                json.loads(grade_ids) if isinstance(grade_ids, str) else grade_ids
            )
    if not set(PRODUCT_KINDS) <= {kind for kind, _ in saved}:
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
    op.execute(
        sa.text(
            """
            INSERT INTO role (id, name, description, created_at, updated_at)
            VALUES (CAST(:id AS uuid), :name, :description, NOW(), NOW())
            ON CONFLICT (name) DO NOTHING
            """
        ).bindparams(id=str(uuid.uuid4()), name=ROLE_NAME, description=ROLE_DESCRIPTION)
    )
    op.execute(
        sa.text(
            """
            INSERT INTO role_permission (role_id, permission_id)
            SELECT role.id, permission.id FROM role, permission
            WHERE role.name = :name AND permission.key = ANY(:keys)
            ON CONFLICT DO NOTHING
            """
        ).bindparams(
            sa.bindparam("name", ROLE_NAME),
            sa.bindparam("keys", [key for key, _ in NEW_KEYS]),
        )
    )
    # gms-lead holds every key, as in DEFAULT_ROLES.
    op.execute(
        sa.text(
            """
            INSERT INTO role_permission (role_id, permission_id)
            SELECT role.id, permission.id FROM role, permission
            WHERE role.name = 'gms-lead' AND permission.key = ANY(:keys)
            ON CONFLICT DO NOTHING
            """
        ).bindparams(sa.bindparam("keys", [key for key, _ in NEW_KEYS]))
    )
    grades = _policy_grades(connection)
    if not grades:
        return
    today = datetime.now(ZoneInfo("America/Grenada")).date()
    # The same rule as ``product_access.allowed_kinds`` for a non-superuser.
    params = {
        "name": ROLE_NAME,
        "departments": list(GMS_DEPARTMENT_IDS),
        "grades": grades,
        "today": today,
    }
    connection.execute(
        sa.text(
            """
            CREATE TEMPORARY TABLE wx_authors ON COMMIT DROP AS
            SELECT DISTINCT employment.user_id, employment.organisation_id
            FROM hr.employment_record AS employment
            JOIN "user" AS account ON account.id = employment.user_id
            JOIN staff_credential AS credential ON credential.user_id = account.id
            JOIN hr.grade AS grade ON grade.id = employment.grade_id
                AND grade.department_id = employment.department_id
            WHERE account.is_active
                AND NOT account.registration_pending
                AND NOT account.is_superuser
                AND credential.revoked_at IS NULL
                AND employment.status = 'ACTIVE'
                AND (employment.end_date IS NULL OR employment.end_date >= :today)
                AND employment.department_id = ANY(:departments)
                AND grade.is_active
                AND grade.id = ANY(:grades)
            """
        ),
        params,
    )
    connection.execute(
        sa.text(
            """
            INSERT INTO user_role (user_id, role_id)
            SELECT qualifier.user_id, role.id
            FROM wx_authors AS qualifier
            JOIN role ON role.name = :name
            ON CONFLICT DO NOTHING
            """
        ),
        {"name": ROLE_NAME},
    )
    # One audit row per grant, written by the system (no actor), like the daily jobs.
    connection.execute(
        sa.text(
            """
            WITH inserted AS (
                INSERT INTO user_role_assignment (
                    id, organisation_id, user_id, role_id, scope,
                    effective_from, created_at, updated_at
                )
                SELECT gen_random_uuid(), qualifier.organisation_id,
                    qualifier.user_id, role.id, 'ALL', NOW(), NOW(), NOW()
                FROM wx_authors AS qualifier
                JOIN role ON role.name = :name
                WHERE NOT EXISTS (
                    SELECT 1 FROM user_role_assignment AS held
                    WHERE held.user_id = qualifier.user_id
                        AND held.role_id = role.id
                        AND held.organisation_id = qualifier.organisation_id
                )
                RETURNING id, user_id, organisation_id
            )
            INSERT INTO audit_entry (
                id, entity_type, entity_id, record_type, record_id,
                organisation_id, action, changes, created_at
            )
            SELECT gen_random_uuid(), 'employee', CAST(inserted.user_id AS text),
                'role_assignment', CAST(inserted.id AS text),
                inserted.organisation_id, 'MIGRATION_GRANT',
                CAST(:changes AS json), NOW()
            FROM inserted
            """
        ),
        {
            "name": ROLE_NAME,
            "changes": json.dumps(
                [
                    {
                        "field": "role",
                        "old": None,
                        "new": ROLE_NAME,
                        "sensitive": False,
                    },
                    {"field": "scope", "old": None, "new": "ALL", "sensitive": False},
                ]
            ),
        },
    )
    connection.execute(sa.text("DROP TABLE wx_authors"))


def downgrade() -> None:
    op.execute(
        sa.text(
            """
            DELETE FROM user_role_assignment
            WHERE role_id IN (SELECT id FROM role WHERE name = :name)
            """
        ).bindparams(name=ROLE_NAME)
    )
    op.execute(
        sa.text(
            """
            DELETE FROM user_role
            WHERE role_id IN (SELECT id FROM role WHERE name = :name)
            """
        ).bindparams(name=ROLE_NAME)
    )
    op.execute(
        sa.text(
            """
            DELETE FROM role_permission
            WHERE role_id IN (SELECT id FROM role WHERE name = :name)
            """
        ).bindparams(name=ROLE_NAME)
    )
    op.execute(
        sa.text("DELETE FROM role WHERE name = :name").bindparams(name=ROLE_NAME)
    )
    for key, _description in NEW_KEYS:
        op.execute(
            sa.text(
                """
                DELETE FROM role_permission
                WHERE permission_id IN (SELECT id FROM permission WHERE key = :key)
                """
            ).bindparams(key=key)
        )
