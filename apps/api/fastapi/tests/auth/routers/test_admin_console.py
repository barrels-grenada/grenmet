"""Admin-zone roles, role grants and people (ADR-0070 step 1, issue #2274)."""

import uuid
from datetime import datetime, timedelta, timezone

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit.models import AuditEntry
from src.auth.models import Role, User, UserRoleAssignment, UserRoleLink
from src.auth.permissions import (
    ALL_PERMISSION_KEYS,
    DEFAULT_ROLES,
    seed_permissions_and_roles_async,
)
from src.feature_flags import service as flag_service
from src.feature_flags.keys import ADMIN_CONSOLE_ROLES
from src.feature_flags.schemas import FeatureFlagAudience, FeatureFlagCreate
from src.organisations.models import (
    MembershipRole,
    OrganisationStatus,
    PlatformOrganisation,
)
from tests.factories import make_user
from tests.organisations.support import headers_for, make_org

pytestmark = pytest.mark.mfa_step_up_gate

BASE = "/api/v1/auth/admin"


@pytest.fixture(autouse=True)
async def _seeded(db_async: AsyncSession) -> None:
    await seed_permissions_and_roles_async(db_async)


@pytest.fixture(autouse=True)
def _fresh_cache():
    flag_service.clear_cache()
    yield
    flag_service.clear_cache()


async def _flag_on(db: AsyncSession, actor) -> None:
    await flag_service.create_flag(
        db,
        actor,
        FeatureFlagCreate(
            key=ADMIN_CONSOLE_ROLES,
            enabled=True,
            audience=FeatureFlagAudience(everyone=True),
            success_metric="Console staff can look people up without being superusers",
        ),
    )
    await db.commit()
    flag_service.clear_cache()


async def _console_staff(db: AsyncSession, role_name: str = "console-staff"):
    user = await make_user(db)
    role = await db.scalar(select(Role).where(Role.name == role_name))
    assert role is not None
    db.add(UserRoleLink(user_id=user.id, role_id=role.id))
    await db.commit()
    return headers_for(user)


async def _plain_superuser(db: AsyncSession) -> dict[str, str]:
    """A superuser with no authenticator: passes the superuser check, not MFA."""
    return headers_for(await make_user(db, superuser=True))


# Seeds ---------------------------------------------------------------------


async def test_console_roles_are_seeded_and_held_by_nobody(
    db_async: AsyncSession,
) -> None:
    for name in ("console-developer", "console-staff", "console-admin"):
        role = await db_async.scalar(select(Role).where(Role.name == name))
        assert role is not None
        keys = {p.key for p in await _perms(db_async, role)}
        assert keys == set(DEFAULT_ROLES[name][1]) <= ALL_PERMISSION_KEYS
        assert "app.barrels-admin.access" in keys
        held = await db_async.scalar(
            select(UserRoleLink.user_id).where(UserRoleLink.role_id == role.id)
        )
        assert held is None


async def _perms(db: AsyncSession, role: Role):
    await db.refresh(role, attribute_names=["permissions"])
    return role.permissions


# Roles ---------------------------------------------------------------------


async def test_roles_read_refuses_console_staff(
    async_client: httpx.AsyncClient, db_async: AsyncSession, mfa_admin
) -> None:
    _, headers = await mfa_admin()
    resp = await async_client.get(f"{BASE}/roles", headers=headers)
    assert resp.status_code == 200
    names = {r["name"] for r in resp.json()["data"]}
    assert {"console-staff", "console-admin", "console-developer"} <= names
    staff = next(r for r in resp.json()["data"] if r["name"] == "console-staff")
    assert "user.read.all" in staff["permission_keys"]
    assert staff["holder_count"] == 0
    role_id = staff["id"]
    assert (
        await async_client.get(f"{BASE}/roles/{role_id}", headers=headers)
    ).status_code == 200
    # Console staff hold no auth.role_definitions.read, even with the flag on.
    await _flag_on(db_async, await make_user(db_async, superuser=True))
    holder = await _console_staff(db_async)
    assert (await async_client.get(f"{BASE}/roles", headers=holder)).status_code == 403
    assert (
        await async_client.get(f"{BASE}/roles/{role_id}", headers=holder)
    ).status_code == 403


async def test_roles_pagination(async_client: httpx.AsyncClient, mfa_admin) -> None:
    _, headers = await mfa_admin()
    page = (
        await async_client.get(f"{BASE}/roles?size=2&page=2", headers=headers)
    ).json()
    assert page["size"] == 2
    assert len(page["data"]) == 2
    assert page["count"] > 4


async def test_role_writes_need_mfa_superuser_and_are_audited(
    async_client: httpx.AsyncClient, db_async: AsyncSession, mfa_admin
) -> None:
    body = {"name": f"role-{uuid.uuid4().hex[:6]}", "description": "x"}
    plain = await _plain_superuser(db_async)
    normal = headers_for(await make_user(db_async))
    for headers in (plain, normal):
        assert (
            await async_client.post(f"{BASE}/roles", headers=headers, json=body)
        ).status_code == 403
    admin, headers = await mfa_admin()
    admin_id = admin.id
    created = await async_client.post(f"{BASE}/roles", headers=headers, json=body)
    assert created.status_code == 201, created.text
    role_id = created.json()["id"]
    assert (
        await async_client.patch(
            f"{BASE}/roles/{role_id}", headers=plain, json={"description": "y"}
        )
    ).status_code == 403
    patched = await async_client.patch(
        f"{BASE}/roles/{role_id}", headers=headers, json={"description": "y"}
    )
    assert patched.status_code == 200
    assert patched.json()["description"] == "y"
    assert (
        await async_client.delete(f"{BASE}/roles/{role_id}", headers=plain)
    ).status_code == 403
    assert (
        await async_client.delete(f"{BASE}/roles/{role_id}", headers=headers)
    ).status_code == 204
    assert (
        await async_client.delete(f"{BASE}/roles/{role_id}", headers=headers)
    ).status_code == 404
    actions = set(
        await db_async.scalars(
            select(AuditEntry.action).where(AuditEntry.actor_user_id == admin_id)
        )
    )
    assert {"role_create", "role_update", "role_delete"} <= actions


async def test_role_in_use_cannot_be_deleted(
    async_client: httpx.AsyncClient, db_async: AsyncSession, mfa_admin
) -> None:
    _, headers = await mfa_admin()
    target = await make_user(db_async)
    role = (
        await async_client.post(
            f"{BASE}/roles",
            headers=headers,
            json={"name": f"held-{uuid.uuid4().hex[:6]}"},
        )
    ).json()
    url = f"{BASE}/people/{target.id}/roles/{role['id']}"
    assert (await async_client.put(url, headers=headers)).status_code == 200
    assert (
        await async_client.delete(f"{BASE}/roles/{role['id']}", headers=headers)
    ).status_code == 400


# Plain role links ------------------------------------------------------------


async def test_role_link_grant_revoke_needs_mfa_and_is_audited(
    async_client: httpx.AsyncClient, db_async: AsyncSession, mfa_admin
) -> None:
    target = await make_user(db_async)
    target_id = target.id
    role = await db_async.scalar(select(Role).where(Role.name == "console-staff"))
    role_id = role.id
    url = f"{BASE}/people/{target_id}/roles/{role_id}"
    plain = await _plain_superuser(db_async)
    assert (await async_client.put(url, headers=plain)).status_code == 403
    assert (await async_client.put(url, headers=headers_for(target))).status_code == 403
    admin, headers = await mfa_admin()
    admin_id = admin.id
    assert (await async_client.put(url, headers=headers)).json()["granted"] is True
    assert (
        await async_client.put(url, headers=headers)
    ).status_code == 200  # idempotent
    assert await db_async.get(UserRoleLink, (target_id, role_id)) is not None
    assert (await async_client.delete(url, headers=plain)).status_code == 403
    assert (await async_client.delete(url, headers=headers)).json()["granted"] is False
    db_async.expire_all()
    assert await db_async.get(UserRoleLink, (target_id, role_id)) is None
    actions = list(
        await db_async.scalars(
            select(AuditEntry.action).where(
                AuditEntry.actor_user_id == admin_id,
                AuditEntry.entity_id == str(target_id),
            )
        )
    )
    assert actions.count("role_grant") == 1
    assert actions.count("role_revoke") == 1
    missing = f"{BASE}/people/{uuid.uuid4()}/roles/{role_id}"
    assert (await async_client.put(missing, headers=headers)).status_code == 404


# Role assignments -----------------------------------------------------------


async def test_role_assignments_grant_list_revoke(
    async_client: httpx.AsyncClient, db_async: AsyncSession, mfa_admin
) -> None:
    from src.hr.models import Organisation

    org = await db_async.scalar(select(Organisation))
    assert org is not None
    target = await make_user(db_async)
    role = await db_async.scalar(select(Role).where(Role.name == "staff"))
    body = {
        "user_id": str(target.id),
        "role_id": str(role.id),
        "organisation_id": org.id,
    }
    plain = await _plain_superuser(db_async)
    assert (
        await async_client.post(f"{BASE}/role-assignments", headers=plain, json=body)
    ).status_code == 403
    assert (
        await async_client.get(
            f"{BASE}/role-assignments?user_id={target.id}", headers=headers_for(target)
        )
    ).status_code == 403
    _, headers = await mfa_admin()
    created = await async_client.post(
        f"{BASE}/role-assignments", headers=headers, json=body
    )
    assert created.status_code == 201, created.text
    listed = await async_client.get(
        f"{BASE}/role-assignments?user_id={target.id}", headers=plain
    )
    assert listed.status_code == 200
    assert listed.json()["count"] == 1
    other = await async_client.get(
        f"{BASE}/role-assignments?user_id={uuid.uuid4()}", headers=plain
    )
    assert other.json()["count"] == 0
    aid = created.json()["id"]
    assert (
        await async_client.delete(f"{BASE}/role-assignments/{aid}", headers=plain)
    ).status_code == 403
    assert (
        await async_client.delete(f"{BASE}/role-assignments/{aid}", headers=headers)
    ).status_code == 204
    assert (
        await async_client.delete(f"{BASE}/role-assignments/{aid}", headers=headers)
    ).status_code == 404


@pytest.mark.parametrize("offset_hours", [0, -4])
async def test_role_assignment_end_may_carry_an_offset(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    mfa_admin,
    offset_hours: int,
) -> None:
    """Any zone names the same moment, which is stored and answered in UTC."""
    from src.hr.models import Organisation

    org = await db_async.scalar(select(Organisation))
    assert org is not None
    target = await make_user(db_async)
    role = await db_async.scalar(select(Role).where(Role.name == "staff"))
    _, headers = await mfa_admin()
    zone = timezone(timedelta(hours=offset_hours))
    first, later = (
        (datetime.now(zone) + timedelta(days=days)).replace(microsecond=0)
        for days in (1, 2)
    )

    created = await async_client.post(
        f"{BASE}/role-assignments",
        headers=headers,
        json={
            "user_id": str(target.id),
            "role_id": str(role.id),
            "organisation_id": org.id,
            "effective_to": first.isoformat(),
        },
    )
    assert created.status_code == 201, created.text
    assert datetime.fromisoformat(created.json()["effective_to"]) == first
    url = f"/api/v1/auth/role-assignments/{created.json()['id']}"

    moved = await async_client.patch(
        url, headers=headers, json={"effective_to": later.isoformat()}
    )
    assert moved.status_code == 200, moved.text
    assert datetime.fromisoformat(moved.json()["effective_to"]) == later

    past = (datetime.now(zone) - timedelta(minutes=5)).isoformat()
    refused = await async_client.patch(
        url, headers=headers, json={"effective_to": past}
    )
    assert refused.status_code == 400
    beyond = "9999-12-31T23:59:00-04:00"
    refused = await async_client.patch(
        url, headers=headers, json={"effective_to": beyond}
    )
    assert refused.status_code == 422


# People ---------------------------------------------------------------------


async def test_people_flag_off_superuser_only(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    holder = await _console_staff(db_async)
    assert (await async_client.get(f"{BASE}/people", headers=holder)).status_code == 403
    assert (
        await async_client.get(
            f"{BASE}/people", headers=headers_for(await make_user(db_async))
        )
    ).status_code == 403
    superuser = await _plain_superuser(db_async)
    assert (
        await async_client.get(f"{BASE}/people", headers=superuser)
    ).status_code == 200
    assert (await async_client.get(f"{BASE}/people")).status_code == 401


async def test_people_flag_on_admits_key_holders_only(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    await _flag_on(db_async, await make_user(db_async, superuser=True))
    holder = await _console_staff(db_async)
    assert (await async_client.get(f"{BASE}/people", headers=holder)).status_code == 200
    # console-developer lacks user.read.all.
    dev = await _console_staff(db_async, "console-developer")
    assert (await async_client.get(f"{BASE}/people", headers=dev)).status_code == 403
    assert (
        await async_client.get(
            f"{BASE}/people", headers=headers_for(await make_user(db_async))
        )
    ).status_code == 403
    superuser = await _plain_superuser(db_async)
    assert (
        await async_client.get(f"{BASE}/people", headers=superuser)
    ).status_code == 200


async def test_people_search_pagination_and_fields(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    superuser = await _plain_superuser(db_async)
    tag = uuid.uuid4().hex[:8]
    users = [
        await make_user(db_async, email=f"zed{i}.{tag}@example.com") for i in range(3)
    ]
    user_ids = [u.id for u in users]
    org = await make_org(
        db_async, "Zed Salon", members=((users[0], MembershipRole.OWNER),)
    )
    org_id = org.id
    role = await db_async.scalar(select(Role).where(Role.name == "console-staff"))
    db_async.add(UserRoleLink(user_id=user_ids[0], role_id=role.id))
    users[2].is_active = False
    await db_async.commit()

    resp = await async_client.get(f"{BASE}/people?search=ZED0.{tag}", headers=superuser)
    assert resp.status_code == 200
    assert resp.json()["count"] == 1
    page1 = await async_client.get(
        f"{BASE}/people?search={tag}&size=2&page=1", headers=superuser
    )
    page2 = await async_client.get(
        f"{BASE}/people?search={tag}&size=2&page=2", headers=superuser
    )
    assert page1.json()["count"] == 3
    assert len(page1.json()["data"]) == 2
    assert len(page2.json()["data"]) == 1
    ids = {p["id"] for p in page1.json()["data"]} | {
        p["id"] for p in page2.json()["data"]
    }
    assert ids == {str(i) for i in user_ids}
    by_id = {p["id"]: p for p in [*page1.json()["data"], *page2.json()["data"]]}
    first = by_id[str(user_ids[0])]
    assert first["organisations"][0]["name"] == "Zed Salon"
    assert first["organisations"][0]["organisation_id"] == org_id
    assert first["role_names"] == ["console-staff"]
    assert first["status"] == "active"
    assert by_id[str(user_ids[2])]["status"] == "inactive"
    inactive = await async_client.get(
        f"{BASE}/people?search={tag}&status=inactive", headers=superuser
    )
    assert inactive.json()["count"] == 1
    # LIKE wildcards in the search are literal.
    assert (
        await async_client.get(f"{BASE}/people?search=%25", headers=superuser)
    ).json()["count"] == 0
    # Nothing secret leaves.
    text = page1.text
    for forbidden in (
        "hashed_password",
        "totp",
        "mfa_recovery",
        "phone",
        "known_device",
    ):
        assert forbidden not in text


async def test_people_reads_are_audited_without_the_search_text(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await make_user(db_async, superuser=True)
    user_id = user.id
    secret_term = f"findme{uuid.uuid4().hex[:6]}"
    await async_client.get(
        f"{BASE}/people?search={secret_term}", headers=headers_for(user)
    )
    db_async.expire_all()
    entries = list(
        await db_async.scalars(
            select(AuditEntry).where(
                AuditEntry.actor_user_id == user_id, AuditEntry.action == "people_read"
            )
        )
    )
    assert len(entries) == 1
    assert secret_term not in str(entries[0].changes)


async def test_organisation_admin_cannot_read_people(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    owner = await make_user(db_async)
    org = await make_org(db_async, "Salon", members=((owner, MembershipRole.OWNER),))
    headers = headers_for(owner, org.id)
    assert (
        await async_client.get(f"{BASE}/people", headers=headers)
    ).status_code == 403
    await _flag_on(db_async, await make_user(db_async, superuser=True))
    assert (
        await async_client.get(f"{BASE}/people", headers=headers)
    ).status_code == 403


# Atomic audit ---------------------------------------------------------------


class _AuditDown(RuntimeError):
    pass


async def _audit_fails(*_args: object, **_kwargs: object) -> None:
    raise _AuditDown


async def test_failed_audit_write_rolls_the_change_back(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    mfa_admin,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from src.audit import service as audit_service
    from src.hr.models import Organisation

    _, headers = await mfa_admin()
    target = await make_user(db_async)
    target_id = target.id
    org = await db_async.scalar(select(Organisation))
    staff = await db_async.scalar(select(Role).where(Role.name == "staff"))
    console = await db_async.scalar(select(Role).where(Role.name == "console-staff"))
    org_id, staff_id, console_id = org.id, staff.id, console.id
    kept = (
        await async_client.post(
            f"{BASE}/roles",
            headers=headers,
            json={"name": f"keep-{uuid.uuid4().hex[:6]}"},
        )
    ).json()
    assignment = await async_client.post(
        f"{BASE}/role-assignments",
        headers=headers,
        json={
            "user_id": str(target_id),
            "role_id": str(staff_id),
            "organisation_id": org_id,
        },
    )
    assert assignment.status_code == 201
    monkeypatch.setattr(audit_service, "record_change", _audit_fails)
    new_name = f"gone-{uuid.uuid4().hex[:6]}"
    attempts = [
        ("post", f"{BASE}/roles", {"json": {"name": new_name}}),
        ("patch", f"{BASE}/roles/{kept['id']}", {"json": {"description": "changed"}}),
        ("delete", f"{BASE}/roles/{kept['id']}", {}),
        ("put", f"{BASE}/people/{target_id}/roles/{console_id}", {}),
        (
            "post",
            f"{BASE}/role-assignments",
            {
                "json": {
                    "user_id": str(target_id),
                    "role_id": str(console_id),
                    "organisation_id": org_id,
                }
            },
        ),
        ("delete", f"{BASE}/role-assignments/{assignment.json()['id']}", {}),
    ]
    for method, url, kwargs in attempts:
        with pytest.raises(_AuditDown):
            await getattr(async_client, method)(url, headers=headers, **kwargs)
    db_async.expire_all()
    assert await db_async.scalar(select(Role).where(Role.name == new_name)) is None
    still = await db_async.get(Role, uuid.UUID(kept["id"]))
    assert still is not None
    assert still.description != "changed"
    assert await db_async.get(UserRoleLink, (target_id, console_id)) is None
    live = list(
        await db_async.scalars(
            select(UserRoleAssignment.id).where(UserRoleAssignment.user_id == target_id)
        )
    )
    assert [str(i) for i in live] == [assignment.json()["id"]]


async def test_role_audit_records_before_and_after_and_acting_role(
    async_client: httpx.AsyncClient, db_async: AsyncSession, mfa_admin
) -> None:
    admin, headers = await mfa_admin()
    admin_id = admin.id
    created = (
        await async_client.post(
            f"{BASE}/roles",
            headers=headers,
            json={"name": "alpha-role", "description": "a"},
        )
    ).json()
    await async_client.patch(
        f"{BASE}/roles/{created['id']}", headers=headers, json={"name": "beta-role"}
    )
    await async_client.delete(f"{BASE}/roles/{created['id']}", headers=headers)
    rows = {
        e.action: {c["field"]: (c["old"], c["new"]) for c in e.changes}
        for e in await db_async.scalars(
            select(AuditEntry).where(AuditEntry.actor_user_id == admin_id)
        )
    }
    assert rows["role_create"]["name"] == (None, "alpha-role")
    assert rows["role_update"] == {
        "acting_as": (None, "superuser"),
        "name": ("alpha-role", "beta-role"),
    }
    assert rows["role_delete"]["name"] == ("beta-role", None)


async def test_holder_count_includes_assignments_and_link_needs_a_live_account(
    async_client: httpx.AsyncClient, db_async: AsyncSession, mfa_admin
) -> None:
    from src.hr.models import Organisation

    _, headers = await mfa_admin()
    target = await make_user(db_async)
    inactive = await make_user(db_async)
    inactive.is_active = False
    unverified = await make_user(db_async, verified=False)
    org = await db_async.scalar(select(Organisation))
    role = await db_async.scalar(select(Role).where(Role.name == "staff"))
    ids = (target.id, inactive.id, unverified.id, org.id, role.id)
    t_id, i_id, u_id, org_id, role_id = ids
    await db_async.commit()
    await async_client.post(
        f"{BASE}/role-assignments",
        headers=headers,
        json={"user_id": str(t_id), "role_id": str(role_id), "organisation_id": org_id},
    )
    shown = (await async_client.get(f"{BASE}/roles/{role_id}", headers=headers)).json()
    assert shown["holder_count"] >= 1
    assert (
        await async_client.put(f"{BASE}/people/{i_id}/roles/{role_id}", headers=headers)
    ).status_code == 400
    assert (
        await async_client.put(f"{BASE}/people/{u_id}/roles/{role_id}", headers=headers)
    ).status_code == 403


# Reads for the roles, people and organisation screens (#2311) ---------------

_SECRET_WORDS = (
    "hashed_password",
    "password",
    "totp",
    "mfa",
    "recovery",
    "token",
    "known_device",
    "phone",
)


async def _holder_setup(db: AsyncSession):
    """Role 'staff' held by two plain links and one live assignment."""
    from src.hr.models import Organisation

    tag = uuid.uuid4().hex[:6]
    role = await db.scalar(select(Role).where(Role.name == "console-staff"))
    org = await db.scalar(select(Organisation))
    users = [
        await make_user(db, email=f"holder{i}.{tag}@example.com") for i in range(3)
    ]
    ids = [u.id for u in users]
    role_id, org_id = role.id, org.id
    db.add(UserRoleLink(user_id=ids[0], role_id=role_id))
    db.add(UserRoleLink(user_id=ids[1], role_id=role_id))
    db.add(UserRoleAssignment(user_id=ids[2], role_id=role_id, organisation_id=org_id))
    await db.commit()
    return role_id, ids, org_id


async def test_role_holders_refuse_console_staff_even_with_flag_on(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    role_id, _, _ = await _holder_setup(db_async)
    url = f"{BASE}/roles/{role_id}/holders"
    await _flag_on(db_async, await make_user(db_async, superuser=True))
    assert (
        await async_client.get(url, headers=await _console_staff(db_async))
    ).status_code == 403
    assert (
        await async_client.get(url, headers=headers_for(await make_user(db_async)))
    ).status_code == 403
    assert (await async_client.get(url)).status_code == 401
    assert (
        await async_client.get(url, headers=await _plain_superuser(db_async))
    ).status_code == 200
    unknown = f"{BASE}/roles/{uuid.uuid4()}/holders"
    assert (
        await async_client.get(unknown, headers=await _plain_superuser(db_async))
    ).status_code == 404


async def test_role_holders_list_paginate_and_stay_clean(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    role_id, ids, org_id = await _holder_setup(db_async)
    headers = await _plain_superuser(db_async)
    url = f"{BASE}/roles/{role_id}/holders"
    full = (await async_client.get(url, headers=headers)).json()
    assert full["count"] == 3
    by_user = {h["user_id"]: h for h in full["data"]}
    assert set(by_user) == {str(i) for i in ids}
    assert by_user[str(ids[0])]["organisation_id"] is None
    assert by_user[str(ids[0])]["assignment_id"] is None
    assigned = by_user[str(ids[2])]
    assert assigned["organisation_id"] == org_id
    assert assigned["assignment_id"]
    assert assigned["since"]
    assert assigned["organisation_name"]
    page1 = (await async_client.get(f"{url}?size=2&page=1", headers=headers)).json()
    page2 = (await async_client.get(f"{url}?size=2&page=2", headers=headers)).json()
    assert (page1["count"], len(page1["data"]), len(page2["data"])) == (3, 2, 1)
    assert {h["user_id"] for h in page1["data"] + page2["data"]} == set(by_user)
    for item in full["data"]:
        assert set(item) == {
            "user_id",
            "full_name",
            "email",
            "organisation_id",
            "organisation_name",
            "assignment_id",
            "since",
        }


async def test_role_holders_skip_expired_assignments(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    from datetime import timedelta

    from src.utils.datetime import utc_now

    role_id, ids, _ = await _holder_setup(db_async)
    row = await db_async.scalar(
        select(UserRoleAssignment).where(UserRoleAssignment.user_id == ids[2])
    )
    row.effective_to = utc_now() - timedelta(days=1)
    await db_async.commit()
    resp = await async_client.get(
        f"{BASE}/roles/{role_id}/holders", headers=await _plain_superuser(db_async)
    )
    assert resp.json()["count"] == 2


async def test_role_holders_skip_ended_employment_with_future_end_date(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    """#2335: ended employment is not in effect, even before the assignment ends."""
    from datetime import timedelta

    from src.hr.models import Department, EmploymentRecord, EmploymentStatus
    from src.utils.datetime import utc_now

    role_id, ids, org_id = await _holder_setup(db_async)
    row = await db_async.scalar(
        select(UserRoleAssignment).where(UserRoleAssignment.user_id == ids[2])
    )
    row.effective_to = utc_now() + timedelta(days=30)
    department = Department(
        organisation_id=org_id,
        code=f"d{uuid.uuid4().hex[:6]}",
        id=f"d{uuid.uuid4().hex[:6]}",
        name="Ended holders test",
    )
    db_async.add(department)
    await db_async.flush()
    db_async.add(
        EmploymentRecord(
            organisation_id=org_id,
            department_id=department.id,
            user_id=ids[2],
            employee_number=f"E-{uuid.uuid4().hex[:8]}",
            position="Officer",
            status=EmploymentStatus.TERMINATED,
        )
    )
    await db_async.commit()
    resp = await async_client.get(
        f"{BASE}/roles/{role_id}/holders", headers=await _plain_superuser(db_async)
    )
    body = resp.json()
    assert body["count"] == 2
    assert str(ids[2]) not in {h["user_id"] for h in body["data"]}


async def _ended_holder_setup(db: AsyncSession, role_name: str):
    """Role held by one live link plus one assignment that is not in effect."""
    from src.hr.models import Department, Organisation

    role = await db.scalar(select(Role).where(Role.name == role_name))
    org = await db.scalar(select(Organisation))
    department = Department(
        organisation_id=org.id,
        code=f"d{uuid.uuid4().hex[:6]}",
        id=f"d{uuid.uuid4().hex[:6]}",
        name="Not in effect test",
    )
    db.add(department)
    live = await make_user(db)
    hidden = await make_user(db)
    await db.flush()
    db.add(UserRoleLink(user_id=live.id, role_id=role.id))
    return (role.id, hidden.id, org.id, department.id)


async def _holder_views(async_client, db: AsyncSession, role_id):
    headers = await _plain_superuser(db)
    listed = (
        await async_client.get(f"{BASE}/roles/{role_id}/holders", headers=headers)
    ).json()
    shown = (await async_client.get(f"{BASE}/roles/{role_id}", headers=headers)).json()
    return listed, shown


async def test_holder_count_matches_list_for_ended_employment(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    from datetime import timedelta

    from src.hr.models import EmploymentRecord, EmploymentStatus
    from src.utils.datetime import utc_now

    role_id, hidden_id, org_id, dept_id = await _ended_holder_setup(
        db_async, "console-staff"
    )
    db_async.add(
        UserRoleAssignment(
            user_id=hidden_id,
            role_id=role_id,
            organisation_id=org_id,
            effective_to=utc_now() + timedelta(days=30),
        )
    )
    db_async.add(
        EmploymentRecord(
            organisation_id=org_id,
            department_id=dept_id,
            user_id=hidden_id,
            employee_number=f"E-{uuid.uuid4().hex[:8]}",
            position="Officer",
            status=EmploymentStatus.TERMINATED,
        )
    )
    await db_async.commit()
    listed, shown = await _holder_views(async_client, db_async, role_id)
    assert listed["count"] == 1
    assert shown["holder_count"] == listed["count"]


async def test_holder_count_and_list_skip_deactivated_account(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    role_id, hidden_id, org_id, _ = await _ended_holder_setup(db_async, "console-staff")
    hidden = await db_async.get(User, hidden_id)
    hidden.is_active = False
    db_async.add(
        UserRoleAssignment(user_id=hidden_id, role_id=role_id, organisation_id=org_id)
    )
    await db_async.commit()
    listed, shown = await _holder_views(async_client, db_async, role_id)
    assert listed["count"] == 1
    assert shown["holder_count"] == 1


async def test_holder_count_and_list_skip_authority_role_without_appointment(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    from src.auth.models import RoleAssignmentScope

    role_id, hidden_id, org_id, dept_id = await _ended_holder_setup(
        db_async, "department-manager"
    )
    db_async.add(
        UserRoleAssignment(
            user_id=hidden_id,
            role_id=role_id,
            organisation_id=org_id,
            department_id=dept_id,
            scope=RoleAssignmentScope.DEPARTMENT,
        )
    )
    await db_async.commit()
    listed, shown = await _holder_views(async_client, db_async, role_id)
    assert listed["count"] == 1
    assert shown["holder_count"] == 1


async def test_role_delete_refusal_names_inactive_assignments(
    async_client: httpx.AsyncClient, db_async: AsyncSession, mfa_admin
) -> None:
    from src.auth.constants import ERROR_ROLE_ONLY_INACTIVE_ASSIGNMENTS

    _, headers = await mfa_admin()
    role = Role(name=f"inactive-{uuid.uuid4().hex[:6]}", description="x")
    db_async.add(role)
    other = await make_user(db_async)
    other.is_active = False
    from src.hr.models import Organisation

    org = await db_async.scalar(select(Organisation))
    await db_async.flush()
    db_async.add(
        UserRoleAssignment(user_id=other.id, role_id=role.id, organisation_id=org.id)
    )
    role_id = role.id
    await db_async.commit()
    resp = await async_client.delete(f"{BASE}/roles/{role_id}", headers=headers)
    assert resp.status_code == 400
    assert resp.json()["detail"] == ERROR_ROLE_ONLY_INACTIVE_ASSIGNMENTS


async def test_person_flag_off_and_on_admission(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    _, ids, _ = await _holder_setup(db_async)
    url = f"{BASE}/people/{ids[0]}"
    holder = await _console_staff(db_async)
    assert (await async_client.get(url, headers=holder)).status_code == 403
    assert (
        await async_client.get(url, headers=await _plain_superuser(db_async))
    ).status_code == 200
    await _flag_on(db_async, await make_user(db_async, superuser=True))
    assert (await async_client.get(url, headers=holder)).status_code == 200
    dev = await _console_staff(db_async, "console-developer")
    assert (await async_client.get(url, headers=dev)).status_code == 403
    assert (
        await async_client.get(url, headers=headers_for(await make_user(db_async)))
    ).status_code == 403
    assert (await async_client.get(url)).status_code == 401
    assert (
        await async_client.get(
            f"{BASE}/people/{uuid.uuid4()}", headers=await _plain_superuser(db_async)
        )
    ).status_code == 404


async def test_person_detail_fields_links_assignments_no_secrets(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    role_id, ids, org_id = await _holder_setup(db_async)
    headers = await _plain_superuser(db_async)
    link = (await async_client.get(f"{BASE}/people/{ids[0]}", headers=headers)).json()
    assert link["role_links"] == [
        {"role_id": str(role_id), "role_name": "console-staff"}
    ]
    assert link["assignments"] == []
    assert link["role_names"] == ["console-staff"]
    resp = await async_client.get(f"{BASE}/people/{ids[2]}", headers=headers)
    body = resp.json()
    assert body["role_links"] == []
    assert len(body["assignments"]) == 1
    assert body["assignments"][0]["organisation_id"] == org_id
    assert body["assignments"][0]["since"]
    listed = (
        await async_client.get(f"{BASE}/people?search={body['email']}", headers=headers)
    ).json()["data"][0]
    assert {k: body[k] for k in listed} == listed
    assert set(body) - set(listed) == {"role_links", "assignments"}
    lowered = resp.text.lower()
    for forbidden in _SECRET_WORDS:
        assert forbidden not in lowered


async def test_person_and_holder_reads_are_audited(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    role_id, ids, _ = await _holder_setup(db_async)
    admin = await make_user(db_async, superuser=True)
    admin_id = admin.id
    headers = headers_for(admin)
    await async_client.get(f"{BASE}/people/{ids[0]}", headers=headers)
    await async_client.get(f"{BASE}/roles/{role_id}/holders", headers=headers)
    db_async.expire_all()
    entries = list(
        await db_async.scalars(
            select(AuditEntry).where(
                AuditEntry.actor_user_id == admin_id,
                AuditEntry.action == "people_read",
            )
        )
    )
    assert {e.entity_id for e in entries} == {str(ids[0]), str(role_id)}
    assert all("example.com" not in str(e.changes) for e in entries)


async def test_organisation_picker(
    async_client: httpx.AsyncClient, db_async: AsyncSession, mfa_admin
) -> None:
    from src.hr.models import Organisation

    hr_org = await db_async.scalar(select(Organisation))
    owner = await make_user(db_async)
    other = await make_org(
        db_async, "Zzz Picker Salon", members=((owner, MembershipRole.OWNER),)
    )
    hr_id = hr_org.id
    hr_name = hr_org.name
    other_id = other.id
    headers = await _plain_superuser(db_async)
    await _flag_on(db_async, await make_user(db_async, superuser=True))
    for denied in (
        await _console_staff(db_async),
        headers_for(await make_user(db_async)),
        headers_for(owner, other_id),
    ):
        assert (
            await async_client.get(f"{BASE}/organisations", headers=denied)
        ).status_code == 403
    resp = await async_client.get(f"{BASE}/organisations", headers=headers)
    assert resp.status_code == 200
    data = resp.json()["data"]
    assert all(set(o) == {"id", "name", "has_hr_admin"} for o in data)
    assert hr_id in {o["id"] for o in data}
    found = await async_client.get(
        f"{BASE}/organisations?search={hr_name[:4].upper()}&size=1", headers=headers
    )
    assert found.json()["size"] == 1
    assert found.json()["count"] >= 1
    assert (
        await async_client.get(f"{BASE}/organisations?search=%25", headers=headers)
    ).json()["count"] == 0
    # An organisation with no HR employer row cannot take an assignment: not offered.
    assert other_id not in {o["id"] for o in data}
    # A reader who is not a superuser does not learn who has an HR administrator, and
    # still sees an inactive organisation. A superuser chooses among the active ones.
    user, reader = await mfa_admin()
    role = await db_async.scalar(select(Role).where(Role.name == "console-admin"))
    assert role is not None
    user.is_superuser = False
    db_async.add(UserRoleLink(user_id=user.id, role_id=role.id))
    platform = await db_async.get(PlatformOrganisation, hr_id)
    assert platform is not None
    platform.status = OrganisationStatus.SUSPENDED
    await db_async.commit()
    seen = await async_client.get(f"{BASE}/organisations", headers=reader)
    assert seen.status_code == 200, seen.text
    assert {o["id"]: o["has_hr_admin"] for o in seen.json()["data"]}[hr_id] is None
    active = await async_client.get(f"{BASE}/organisations", headers=headers)
    assert hr_id not in {o["id"] for o in active.json()["data"]}
