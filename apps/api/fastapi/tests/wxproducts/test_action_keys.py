"""One key per weather authoring action, on top of the grade policy (#3424 B1).

Draft, publish and withdraw, starting a tropical system, and the two NHC operator
actions each need their own key as well as product access for the kind. Each action
is refused without its key, allowed with it, and a key for another action does not
stand in for it.
"""

import uuid
from datetime import timedelta
from types import ModuleType

import httpx
import pytest
from alembic.config import Config
from alembic.migration import MigrationContext
from alembic.operations import Operations
from alembic.script import ScriptDirectory
from sqlalchemy import Connection, func, select, text
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm.attributes import set_committed_value

from src.audit.models import AuditEntry
from src.auth.access import effective_roles
from src.auth.config import auth_settings
from src.auth.models import (
    Permission,
    Role,
    RoleAssignmentScope,
    RolePermissionLink,
    User,
    UserRoleAssignment,
    UserRoleLink,
)
from src.auth.permissions import (
    ALL_PERMISSION_KEYS,
    DEFAULT_ROLES,
    LATE_BUNDLE_KEYS,
    seed_permissions_and_roles_async,
)
from src.auth.policy import require_permission
from src.auth.utils import create_access_token
from src.baseline import product_access
from src.hr.models import Department, EmploymentRecord, Grade, Organisation
from src.staff.models import EmploymentStatus, StaffCredential
from src.utils.datetime import utc_now
from src.utils.timezones import local_today
from src.wxproducts.dependencies import PRODUCT_ACTION_KEYS, SYSTEM_CREATE_KEY
from tests.factories import (
    make_role_with_permission,
    make_user,
)
from tests.wxproducts.test_authoring import actor as actor
from tests.wxproducts.test_authoring import current_input
from tests.wxproducts.test_authoring import weather_sessions as weather_sessions

BASE = "/api/v1/wxproducts"
ACTION_KEYS = (
    "wxproducts.products.draft",
    "wxproducts.products.publish",
    "wxproducts.products.withdraw",
    "wxproducts.systems.create",
    "nhc.pulls.create",
    "nhc.points.sample",
)


async def _headers(db: AsyncSession, *keys: str) -> dict[str, str]:
    """A non-superuser whose only role grants ``keys``, with a session token."""
    user = await make_user(db)
    role, _ = await make_role_with_permission(db, *keys)
    user.roles = [role]
    await db.commit()
    token = create_access_token(
        user.id,
        expires_delta=timedelta(minutes=auth_settings.ACCESS_TOKEN_EXPIRE_MINUTES),
    )
    return {"Authorization": f"Bearer {token}"}


@pytest.fixture
def grade_access(monkeypatch: pytest.MonkeyPatch) -> None:
    """Every account passes the grade policy, so only the keys decide."""

    async def allowed(*_args):
        return list(product_access.PRODUCT_KINDS)

    monkeypatch.setattr(product_access, "allowed_kinds", allowed)


def test_the_action_keys_are_registered_and_granted_to_gms_leads() -> None:
    assert set(ACTION_KEYS) <= set(ALL_PERMISSION_KEYS)
    assert set(PRODUCT_ACTION_KEYS.values()) | {SYSTEM_CREATE_KEY} <= set(ACTION_KEYS)
    for key in ACTION_KEYS:
        assert key in DEFAULT_ROLES["gms-lead"][1]
        # A default-role key, never a late one: seeding must not hand it to a
        # gms-lead an organisation has already narrowed.
        assert ("gms-lead", key) not in LATE_BUNDLE_KEYS


@pytest.mark.usefixtures("grade_access")
async def test_each_product_action_needs_its_own_key(
    async_client: httpx.AsyncClient, db_async: AsyncSession, weather_sessions
) -> None:
    assert weather_sessions is not None
    draft = current_input(action="draft").model_dump(mode="json")
    nobody = await _headers(db_async)
    drafter = await _headers(db_async, "wxproducts.products.draft")
    publisher = await _headers(db_async, "wxproducts.products.publish")
    withdrawer = await _headers(db_async, "wxproducts.products.withdraw")

    # Grade access alone is not enough, and a key for another action does not stand in.
    for headers in (nobody, publisher, withdrawer):
        refused = await async_client.post(
            f"{BASE}/products", headers=headers, json=draft
        )
        assert refused.status_code == 403, refused.text
    saved = await async_client.post(f"{BASE}/products", headers=drafter, json=draft)
    assert saved.status_code == 200, saved.text

    publish = {
        **draft,
        "action": "publish",
        "expectedRevision": 1,
        "changeSummary": "Issue",
    }
    for headers in (nobody, drafter, withdrawer):
        refused = await async_client.post(
            f"{BASE}/products", headers=headers, json=publish
        )
        assert refused.status_code == 403, refused.text
    published = await async_client.post(
        f"{BASE}/products", headers=publisher, json=publish
    )
    assert published.status_code == 200, published.text

    withdraw = {
        **draft,
        "action": "withdraw",
        "expectedRevision": 2,
        "changeSummary": "Withdraw",
    }
    for headers in (nobody, drafter, publisher):
        refused = await async_client.post(
            f"{BASE}/products", headers=headers, json=withdraw
        )
        assert refused.status_code == 403, refused.text
    withdrawn = await async_client.post(
        f"{BASE}/products", headers=withdrawer, json=withdraw
    )
    assert withdrawn.status_code == 200, withdrawn.text


@pytest.mark.usefixtures("grade_access")
async def test_the_key_does_not_replace_the_grade_policy(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    weather_sessions,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    assert weather_sessions is not None

    async def nothing(*_args):
        return []

    monkeypatch.setattr(product_access, "allowed_kinds", nothing)
    holder = await _headers(db_async, *ACTION_KEYS)
    refused = await async_client.post(
        f"{BASE}/products",
        headers=holder,
        json=current_input(action="draft").model_dump(mode="json"),
    )
    assert refused.status_code == 403


@pytest.mark.usefixtures("grade_access")
async def test_starting_a_tropical_system_needs_its_key(
    async_client: httpx.AsyncClient, db_async: AsyncSession, weather_sessions
) -> None:
    assert weather_sessions is not None
    body = {"name": "Invest 94L", "feature_type": "disturbance", "season": 2026}
    others = await _headers(
        db_async,
        "wxproducts.systems.manage",
        "wxproducts.products.draft",
        "wxproducts.products.publish",
    )
    refused = await async_client.post(
        f"{BASE}/tropical-systems", headers=others, json=body
    )
    assert refused.status_code == 403, refused.text
    creator = await _headers(db_async, "wxproducts.systems.create")
    created = await async_client.post(
        f"{BASE}/tropical-systems", headers=creator, json=body
    )
    assert created.status_code == 201, created.text


@pytest.mark.usefixtures("grade_access")
async def test_saving_an_aviation_draft_needs_the_draft_key(
    async_client: httpx.AsyncClient, db_async: AsyncSession, weather_sessions
) -> None:
    from tests.wxproducts.test_aviation import payload

    assert weather_sessions is not None
    body = payload().model_dump(mode="json")
    publisher = await _headers(db_async, "wxproducts.products.publish")
    refused = await async_client.post(
        f"{BASE}/aviation/drafts", headers=publisher, json=body
    )
    assert refused.status_code == 403, refused.text
    drafter = await _headers(db_async, "wxproducts.products.draft")
    saved = await async_client.post(
        f"{BASE}/aviation/drafts", headers=drafter, json=body
    )
    assert saved.status_code == 200, saved.text


@pytest.mark.usefixtures("grade_access")
async def test_reading_and_previewing_stay_on_grade_access_alone(
    async_client: httpx.AsyncClient, db_async: AsyncSession, weather_sessions
) -> None:
    assert weather_sessions is not None
    nobody = await _headers(db_async)
    listed = await async_client.get(
        f"{BASE}/products", headers=nobody, params={"kind": "marine"}
    )
    assert listed.status_code == 200, listed.text
    systems = await async_client.get(f"{BASE}/tropical-systems", headers=nobody)
    assert systems.status_code == 200, systems.text


REVISION = "wxproductactions20261217"


@pytest.fixture
def migration() -> ModuleType:
    target = ScriptDirectory.from_config(Config("alembic.ini")).get_revision(REVISION)
    assert target is not None
    assert target.down_revision == "earthquake20261231"
    return target.module


def _upgrade(connection: Connection, migration: ModuleType) -> None:
    context = MigrationContext.configure(connection)
    with Operations.context(context):
        migration.upgrade()


def _downgrade(connection: Connection, migration: ModuleType) -> None:
    context = MigrationContext.configure(connection)
    with Operations.context(context):
        migration.downgrade()


async def _held(db: AsyncSession, role_id: uuid.UUID) -> set[str]:
    rows = await db.execute(
        select(Permission.key)
        .join(RolePermissionLink, RolePermissionLink.permission_id == Permission.id)
        .where(RolePermissionLink.role_id == role_id)
    )
    return set(rows.scalars())


async def _role_id(db: AsyncSession, name: str) -> uuid.UUID:
    return (await db.execute(select(Role.id).where(Role.name == name))).scalar_one()


async def _holders(db: AsyncSession, role_id: uuid.UUID) -> tuple[set, set]:
    links = await db.execute(
        select(UserRoleLink.user_id).where(UserRoleLink.role_id == role_id)
    )
    assigned = await db.execute(
        select(UserRoleAssignment.user_id).where(UserRoleAssignment.role_id == role_id)
    )
    return set(links.scalars()), set(assigned.scalars())


async def _employ(
    db: AsyncSession,
    grade_id: str,
    *,
    ended: bool = False,
    credential: bool = True,
    superuser: bool = False,
    inactive: bool = False,
    pending: bool = False,
    revoked: bool = False,
    terminated: bool = False,
    link_to: Role | None = None,
) -> uuid.UUID:
    """A GMS employee at ``grade_id``; returns the account id."""
    user = await make_user(db, superuser=superuser)
    user_id = user.id
    db.add(
        EmploymentRecord(
            organisation_id="gaa",
            user_id=user_id,
            department_id="gms",
            grade_id=grade_id,
            employee_number=f"E-{uuid.uuid4().hex[:8]}",
            end_date=local_today() - timedelta(days=1) if ended else None,
            status=EmploymentStatus.TERMINATED
            if terminated
            else EmploymentStatus.ACTIVE,
        )
    )
    user.is_active = not inactive
    user.registration_pending = pending
    if credential:
        db.add(
            StaffCredential(
                user_id=user_id,
                department_id="gms",
                grade_id=grade_id,
                revoked_at=utc_now() if revoked else None,
            )
        )
    if link_to is not None:
        user.roles = [link_to]
    await db.commit()
    return user_id


@pytest.fixture
async def gms_grades(db_async: AsyncSession) -> None:
    await seed_permissions_and_roles_async(db_async)
    if await db_async.get(Organisation, "gaa") is None:
        db_async.add(Organisation(id="gaa", code="GAA", name="GAA"))
    await db_async.flush()
    if await db_async.get(Department, "gms") is None:
        db_async.add(
            Department(id="gms", organisation_id="gaa", code="gms", name="GMS")
        )
    for grade_id, rank in (("TEST_SENIOR", 1), ("TEST_CADET", 2)):
        if await db_async.get(Grade, grade_id) is None:
            db_async.add(
                Grade(
                    id=grade_id,
                    department_id="gms",
                    code=grade_id,
                    label=grade_id,
                    rank=rank,
                )
            )
    await db_async.commit()
    # The policy lets TEST_SENIOR author marine; kinds with no saved row use the
    # default grades, which do not include either test grade.
    await db_async.execute(text("DELETE FROM product_access_policy"))
    await db_async.execute(
        text(
            "INSERT INTO product_access_policy (kind, grade_ids) "
            "VALUES ('marine', CAST(:grades AS json))"
        ),
        {"grades": '["TEST_SENIOR"]'},
    )
    await db_async.commit()


async def test_the_forecast_author_role_is_assigned_to_exactly_todays_authors(
    db_async: AsyncSession, migration: ModuleType, gms_grades: None
) -> None:
    assert gms_grades is None
    staff_id = await _role_id(db_async, "staff")
    staff_before = await _held(db_async, staff_id)
    plain_role, _ = await make_role_with_permission(db_async, "calendar.view")
    plain_only = await _employ(db_async, "TEST_SENIOR", link_to=plain_role)
    nothing_at_all = await _employ(db_async, "TEST_SENIOR")
    ended = await _employ(db_async, "TEST_SENIOR", ended=True)
    cadet = await _employ(db_async, "TEST_CADET")
    no_credential = await _employ(db_async, "TEST_SENIOR", credential=False)
    superuser = await _employ(db_async, "TEST_SENIOR", superuser=True)
    inactive = await _employ(db_async, "TEST_SENIOR", inactive=True)
    pending = await _employ(db_async, "TEST_SENIOR", pending=True)
    revoked = await _employ(db_async, "TEST_SENIOR", revoked=True)
    terminated = await _employ(db_async, "TEST_SENIOR", terminated=True)

    connection = await db_async.connection()
    await connection.run_sync(_upgrade, migration)
    db_async.expire_all()

    author_id = await _role_id(db_async, "gms-forecast-author")
    assert await _held(db_async, author_id) == set(ACTION_KEYS)
    links, assigned = await _holders(db_async, author_id)
    # Authors with only plain links, or no assignment at all, keep their abilities.
    assert links == assigned == {plain_only, nothing_at_all}
    for refused in (
        ended,
        cadet,
        no_credential,
        superuser,
        inactive,
        pending,
        revoked,
        terminated,
    ):
        assert refused not in links | assigned
    rows = (
        (
            await db_async.execute(
                select(UserRoleAssignment).where(
                    UserRoleAssignment.role_id == author_id
                )
            )
        )
        .scalars()
        .all()
    )
    assert {row.user_id for row in rows} == {plain_only, nothing_at_all}
    for row in rows:
        assert row.scope == RoleAssignmentScope.ALL
        assert row.organisation_id == "gaa"
        assert row.department_id is None
    audited = (
        (
            await db_async.execute(
                select(AuditEntry).where(
                    AuditEntry.action == "MIGRATION_GRANT",
                    AuditEntry.record_id.in_([str(row.id) for row in rows]),
                )
            )
        )
        .scalars()
        .all()
    )
    assert len(audited) == len(rows)
    assert {entry.entity_id for entry in audited} == {
        str(plain_only),
        str(nothing_at_all),
    }
    # Nothing shared or default gains a key.
    assert await _held(db_async, staff_id) == staff_before
    assert not set(ACTION_KEYS) & staff_before
    assert set(ACTION_KEYS) <= await _held(
        db_async, await _role_id(db_async, "gms-lead")
    )

    # A re-run changes nothing.
    await connection.run_sync(_upgrade, migration)
    db_async.expire_all()
    assert await _holders(db_async, author_id) == (links, assigned)
    again = await db_async.scalar(
        select(func.count())
        .select_from(AuditEntry)
        .where(AuditEntry.action == "MIGRATION_GRANT")
    )
    assert again == len(rows)
    count = await db_async.scalar(
        select(func.count())
        .select_from(Permission)
        .where(Permission.key.in_(ACTION_KEYS))
    )
    assert count == len(ACTION_KEYS)

    # Downgrade removes the role and everything it granted.
    await connection.run_sync(_downgrade, migration)
    db_async.expire_all()
    assert (
        await db_async.execute(select(Role).where(Role.name == "gms-forecast-author"))
    ).first() is None
    assert await _held(db_async, staff_id) == staff_before


async def test_an_author_given_the_role_passes_the_key_check(
    db_async: AsyncSession, migration: ModuleType, gms_grades: None
) -> None:
    assert gms_grades is None
    author = await _employ(db_async, "TEST_SENIOR")
    connection = await db_async.connection()
    await connection.run_sync(_upgrade, migration)
    db_async.expire_all()
    user = await db_async.get(User, author)
    assert user is not None
    # The roles production resolves for a request, not the raw link.
    roles = await effective_roles(db_async, user)
    for role in roles:
        await db_async.refresh(role, attribute_names=["permissions"])
    set_committed_value(user, "roles", roles)
    assert "gms-forecast-author" in {role.name for role in roles}
    for key in ACTION_KEYS:
        require_permission(current_user=user, permission_key=key)


async def test_rows_for_unknown_kinds_do_not_count_as_a_full_policy(
    db_async: AsyncSession, migration: ModuleType, gms_grades: None
) -> None:
    """A stale row for a retired kind must not hide that a real kind has no row."""
    assert gms_grades is None
    if await db_async.get(Grade, "GMS_SENIOR_TECH") is None:
        db_async.add(
            Grade(
                id="GMS_SENIOR_TECH",
                department_id="gms",
                code="SENIOR_TECH",
                label="Senior tech",
                rank=3,
            )
        )
        await db_async.commit()
    await db_async.execute(text("DELETE FROM product_access_policy"))
    for kind in migration.PRODUCT_KINDS[:-1]:
        await db_async.execute(
            text(
                "INSERT INTO product_access_policy (kind, grade_ids) "
                "VALUES (:kind, CAST('[]' AS json))"
            ),
            {"kind": kind},
        )
    await db_async.execute(
        text(
            "INSERT INTO product_access_policy (kind, grade_ids) "
            "VALUES ('retired-kind', CAST('[\"TEST_CADET\"]' AS json))"
        )
    )
    await db_async.commit()
    # 16 rows, yet "tsunami" has none: the default grades apply, the stale row does not.
    default_author = await _employ(db_async, "GMS_SENIOR_TECH")
    stale_grade = await _employ(db_async, "TEST_CADET")
    connection = await db_async.connection()
    await connection.run_sync(_upgrade, migration)
    db_async.expire_all()
    links, _ = await _holders(db_async, await _role_id(db_async, "gms-forecast-author"))
    assert default_author in links
    assert stale_grade not in links
