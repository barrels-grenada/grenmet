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
from sqlalchemy import Connection, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.config import auth_settings
from src.auth.models import Permission, Role, RolePermissionLink
from src.auth.permissions import ALL_PERMISSION_KEYS, DEFAULT_ROLES, LATE_BUNDLE_KEYS
from src.auth.utils import create_access_token
from src.baseline import product_access
from src.wxproducts.dependencies import PRODUCT_ACTION_KEYS, SYSTEM_CREATE_KEY
from tests.factories import (
    assign_role,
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


async def _held(db: AsyncSession, role_id: uuid.UUID) -> set[str]:
    rows = await db.execute(
        select(Permission.key)
        .join(RolePermissionLink, RolePermissionLink.permission_id == Permission.id)
        .where(RolePermissionLink.role_id == role_id)
    )
    return set(rows.scalars())


async def _employ(db: AsyncSession, grade_id: str, role: Role, department: str):
    """A GMS employee at ``grade_id`` who holds ``role``."""
    from src.hr.models import EmploymentRecord

    user = await make_user(db)
    db.add(
        EmploymentRecord(
            organisation_id="gaa",
            user_id=user.id,
            department_id=department,
            grade_id=grade_id,
            employee_number=f"E-{uuid.uuid4().hex[:8]}",
        )
    )
    await db.commit()
    await assign_role(db, user=user, role=role)
    return user


async def test_everyone_who_passes_the_grade_policy_keeps_their_abilities(
    db_async: AsyncSession, migration: ModuleType
) -> None:
    from sqlalchemy import func

    from src.auth.permissions import seed_permissions_and_roles_async
    from src.hr.models import Department, Grade, Organisation

    await seed_permissions_and_roles_async(db_async)
    if await db_async.get(Organisation, "gaa") is None:
        db_async.add(Organisation(id="gaa", code="GAA", name="GAA"))
    await db_async.flush()
    gms = await db_async.get(Department, "gms")
    if gms is None:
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
    # default grades.
    await db_async.execute(text("DELETE FROM product_access_policy"))
    await db_async.execute(
        text(
            "INSERT INTO product_access_policy (kind, grade_ids) "
            "VALUES ('marine', CAST(:grades AS json))"
        ),
        {"grades": '["TEST_SENIOR"]'},
    )
    await db_async.commit()

    allowed_role, _ = await make_role_with_permission(db_async, "calendar.view")
    cadet_role, _ = await make_role_with_permission(db_async, "calendar.view")
    unheld_role, _ = await make_role_with_permission(db_async, "calendar.view")
    allowed_id, cadet_id, unheld_id = allowed_role.id, cadet_role.id, unheld_role.id
    await _employ(db_async, "TEST_SENIOR", allowed_role, "gms")
    await _employ(db_async, "TEST_CADET", cadet_role, "gms")

    await (await db_async.connection()).run_sync(_upgrade, migration)
    db_async.expire_all()

    assert await _held(db_async, allowed_id) == {"calendar.view", *ACTION_KEYS}
    # Someone who could not author before gains nothing, and no role is created.
    assert await _held(db_async, cadet_id) == {"calendar.view"}
    assert await _held(db_async, unheld_id) == {"calendar.view"}

    # Re-running changes nothing.
    await (await db_async.connection()).run_sync(_upgrade, migration)
    db_async.expire_all()
    assert await _held(db_async, allowed_id) == {"calendar.view", *ACTION_KEYS}
    count = await db_async.scalar(
        select(func.count())
        .select_from(Permission)
        .where(Permission.key.in_(ACTION_KEYS))
    )
    assert count == len(ACTION_KEYS)
