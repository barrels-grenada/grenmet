"""Access governance reads behind global keys (#3424 slice 3).

Access reviews, role definitions, role holders, role assignments and the permission
catalogue were superuser-only. Each read now needs one elevated global key, and the
admin organisation picker needs ``organisations.platform.read``. A superuser holds every
key, so nothing changes for them; the new keys are in no default role.
"""

import uuid

import httpx
import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit.models import AuditEntry
from src.auth import service as auth_service
from src.auth.constants import ERROR_INSUFFICIENT_PRIVILEGES
from src.auth.models import (
    AccessReview,
    Permission,
    Role,
    RoleAssignmentScope,
    UserRoleAssignment,
)
from src.auth.permissions import (
    ALL_PERMISSION_KEYS,
    DEFAULT_ROLES,
    TWO_STEP_PERMISSION_KEYS,
)
from src.auth.policy import ERROR_PERMISSION_DENIED
from src.config import settings
from src.hr.models import Organisation
from tests.auth.test_sign_in_setup import encryption_keys as encryption_keys
from tests.auth.test_sign_in_setup import mfa_headers
from tests.factories import (
    assign_role,
    make_department,
    make_role_with_permission,
    make_user,
)

API = "/api/v1"
REVIEWS = "auth.access_reviews.read"
DEFINITIONS = "auth.role_definitions.read"
HOLDERS = "auth.role_holders.read"
ASSIGNMENTS = "auth.role_assignments.read"
CATALOGUE = "auth.permissions.read"
PICKER = "organisations.platform.read"
NEW_KEYS = frozenset({REVIEWS, DEFINITIONS, HOLDERS, ASSIGNMENTS, CATALOGUE})
# The write and organisation keys nearest to each read: none of them opens it.
NEIGHBOURS = (
    "auth.access_reviews.decide",
    "auth.roles.read",
    "auth.roles.update",
    "auth.permissions.create",
    "organisations.platform.manage",
    "user.roles.assign",
)
READS = (
    pytest.param("/auth/access-reviews", REVIEWS, id="access-reviews"),
    pytest.param("/auth/admin/roles", DEFINITIONS, id="role-definitions"),
    pytest.param("/auth/admin/roles/{role}", DEFINITIONS, id="role-definition"),
    pytest.param("/auth/admin/roles/{role}/holders", HOLDERS, id="role-holders"),
    pytest.param(
        "/auth/admin/role-assignments?user_id={person}",
        ASSIGNMENTS,
        id="role-assignments",
    ),
    pytest.param("/auth/permissions", CATALOGUE, id="permission-catalogue"),
    pytest.param("/auth/permissions/{permission}", CATALOGUE, id="permission"),
    pytest.param("/auth/admin/organisations", PICKER, id="organisation-picker"),
)


async def _url(db: AsyncSession, path: str) -> str:
    """The path with an existing role, permission and person filled in."""
    role, permissions = await make_role_with_permission(db, "roster.view")
    person = await make_user(db)
    return API + path.format(
        role=role.id, permission=permissions[0].id, person=person.id
    )


async def _headers(
    db: AsyncSession, *keys: str, verified: bool = True
) -> dict[str, str]:
    user = await make_user(db)
    if keys:
        role, _ = await make_role_with_permission(db, *keys)
        user.roles = [role]
        await db.commit()
    return await mfa_headers(db, user, verified=verified)


@pytest.mark.parametrize(("path", "key"), READS)
async def test_a_superuser_still_reads_it(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    superuser_token_headers_async: dict[str, str],
    path: str,
    key: str,
) -> None:
    _ = key
    response = await async_client.get(
        await _url(db_async, path), headers=superuser_token_headers_async
    )
    assert response.status_code == 200, response.text


@pytest.mark.usefixtures("encryption_keys")
@pytest.mark.parametrize(("path", "key"), READS)
async def test_a_user_without_the_key_is_refused(
    async_client: httpx.AsyncClient, db_async: AsyncSession, path: str, key: str
) -> None:
    _ = key
    response = await async_client.get(
        await _url(db_async, path), headers=await _headers(db_async)
    )
    assert response.status_code == 403


@pytest.mark.usefixtures("encryption_keys")
@pytest.mark.parametrize(("path", "key"), READS)
async def test_a_user_with_only_that_key_reads_it(
    async_client: httpx.AsyncClient, db_async: AsyncSession, path: str, key: str
) -> None:
    response = await async_client.get(
        await _url(db_async, path), headers=await _headers(db_async, key)
    )
    assert response.status_code == 200, response.text


@pytest.mark.usefixtures("encryption_keys")
@pytest.mark.parametrize(("path", "key"), READS)
async def test_every_neighbouring_key_together_is_refused(
    async_client: httpx.AsyncClient, db_async: AsyncSession, path: str, key: str
) -> None:
    others = sorted((NEW_KEYS | {PICKER, *NEIGHBOURS}) - {key})
    response = await async_client.get(
        await _url(db_async, path), headers=await _headers(db_async, *others)
    )
    assert response.status_code == 403


@pytest.mark.usefixtures("encryption_keys")
@pytest.mark.parametrize(("path", "key"), READS)
async def test_a_key_holder_without_an_mfa_session_is_refused(
    async_client: httpx.AsyncClient, db_async: AsyncSession, path: str, key: str
) -> None:
    response = await async_client.get(
        await _url(db_async, path),
        headers=await _headers(db_async, key, verified=False),
    )
    assert response.status_code == 403


@pytest.mark.usefixtures("encryption_keys")
@pytest.mark.parametrize(("path", "key"), READS)
async def test_a_department_scoped_grant_of_the_key_is_refused(
    async_client: httpx.AsyncClient, db_async: AsyncSession, path: str, key: str
) -> None:
    department = await make_department(db_async, f"dept_{uuid.uuid4().hex[:8]}")
    user = await make_user(db_async)
    role, _ = await make_role_with_permission(db_async, key)
    await assign_role(
        db_async,
        user=user,
        role=role,
        scope=RoleAssignmentScope.DEPARTMENT,
        department_id=department.id,
    )
    response = await async_client.get(
        await _url(db_async, path), headers=await mfa_headers(db_async, user)
    )
    assert response.status_code == 403


@pytest.mark.usefixtures("encryption_keys")
async def test_an_all_scope_grant_in_one_organisation_reads_every_organisation(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    """The keys are global: the organisation a role was granted in does not limit them."""
    other = Organisation(
        id=f"gov_{uuid.uuid4().hex[:8]}",
        code=uuid.uuid4().hex[:10].upper(),
        name="Other employer",
    )
    db_async.add(other)
    await db_async.commit()
    person = await make_user(db_async)
    held, _ = await make_role_with_permission(db_async, "roster.view")
    elsewhere = await assign_role(
        db_async,
        user=person,
        role=held,
        scope=RoleAssignmentScope.ALL,
        organisation_id=other.id,
    )
    reader = await make_user(db_async)
    role, _ = await make_role_with_permission(db_async, ASSIGNMENTS)
    await assign_role(
        db_async, user=reader, role=role, scope=RoleAssignmentScope.ALL
    )  # granted in "gaa"

    response = await async_client.get(
        f"{API}/auth/admin/role-assignments?user_id={person.id}",
        headers=await mfa_headers(db_async, reader),
    )

    assert response.status_code == 200, response.text
    assert [(row["id"], row["organisation_id"]) for row in response.json()["data"]] == [
        (str(elsewhere.id), other.id)
    ]


@pytest.mark.usefixtures("encryption_keys")
@pytest.mark.parametrize(
    ("path", "key"),
    [
        ("/auth/access-reviews", REVIEWS),
        ("/auth/admin/roles/{role}/holders", HOLDERS),
        ("/auth/admin/role-assignments?user_id={person}", ASSIGNMENTS),
    ],
)
async def test_a_read_that_shows_who_has_access_is_audited_without_people(
    async_client: httpx.AsyncClient, db_async: AsyncSession, path: str, key: str
) -> None:
    """ADR-0070: a Barrels person reading client staff leaves a ``people_read`` row."""
    reader = await make_user(db_async)
    role, _ = await make_role_with_permission(db_async, key)
    reader.roles = [role]
    await db_async.commit()
    response = await async_client.get(
        await _url(db_async, path), headers=await mfa_headers(db_async, reader)
    )
    assert response.status_code == 200, response.text
    entries = (
        await db_async.scalars(
            select(AuditEntry).where(
                AuditEntry.actor_user_id == reader.id,
                AuditEntry.action == "people_read",
            )
        )
    ).all()
    assert len(entries) == 1
    recorded = {change["field"]: change["new"] for change in entries[0].changes}
    assert recorded["acting_as"] == role.name
    assert isinstance(recorded["returned"], int)
    assert set(recorded) <= {
        "acting_as",
        "returned",
        "role_holders",
        "role_assignments",
        "decisions",
        "superusers",
    }


@pytest.mark.usefixtures("encryption_keys")
async def test_the_access_review_audit_row_counts_everything_returned(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    """Decisions and superusers are counted too, and no reviewer's reason is copied."""
    person, reviewer = await make_user(db_async), await make_user(db_async)
    reason = f"reason {uuid.uuid4().hex}"
    db_async.add(
        AccessReview(
            assignment_id=uuid.uuid4(),
            subject_id=person.id,
            reviewer_id=reviewer.id,
            decision="RETAIN",
            reason=reason,
            snapshot={},
        )
    )
    reader = await make_user(db_async)
    role, _ = await make_role_with_permission(db_async, REVIEWS)
    reader.roles = [role]
    await db_async.commit()

    response = await async_client.get(
        f"{API}/auth/access-reviews", headers=await mfa_headers(db_async, reader)
    )

    assert response.status_code == 200, response.text
    body = response.json()
    assert reason in {review["reason"] for review in body["reviews"]}
    [entry] = await _people_reads(db_async, reader.id)
    recorded = {change["field"]: change["new"] for change in entry.changes}
    assert recorded == {
        "acting_as": role.name,
        "returned": len(body["assignments"]),
        "decisions": len(body["reviews"]),
        "superusers": len(body["superusers"]),
    }


def test_the_new_keys_are_elevated_and_in_no_default_role() -> None:
    assert set(ALL_PERMISSION_KEYS) >= NEW_KEYS
    assert set(TWO_STEP_PERMISSION_KEYS) >= NEW_KEYS
    for role, (_, role_keys) in DEFAULT_ROLES.items():
        assert not NEW_KEYS & set(role_keys), role


# The reads that write a people_read row, with the key each one needs.
AUDITED = (
    pytest.param("/auth/access-reviews", REVIEWS, id="access-reviews"),
    pytest.param("/auth/admin/roles/{role}/holders", HOLDERS, id="role-holders"),
    pytest.param(
        "/auth/admin/role-assignments?user_id={person}",
        ASSIGNMENTS,
        id="role-assignments",
    ),
)


async def _people_reads(db: AsyncSession, actor_id: uuid.UUID) -> list[AuditEntry]:
    return list(
        (
            await db.scalars(
                select(AuditEntry).where(
                    AuditEntry.actor_user_id == actor_id,
                    AuditEntry.action == "people_read",
                )
            )
        ).all()
    )


@pytest.mark.parametrize(("path", "key"), AUDITED)
async def test_a_superuser_read_is_audited_as_superuser(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    superuser_token_headers_async: dict[str, str],
    path: str,
    key: str,
) -> None:
    _ = key
    superuser = await auth_service.get_user_by_email(
        session=db_async, email=str(settings.FIRST_SUPERUSER)
    )
    assert superuser is not None
    response = await async_client.get(
        await _url(db_async, path), headers=superuser_token_headers_async
    )
    assert response.status_code == 200, response.text
    entries = await _people_reads(db_async, superuser.id)
    assert len(entries) == 1
    recorded = {change["field"]: change["new"] for change in entries[0].changes}
    assert recorded["acting_as"] == "superuser"


@pytest.mark.parametrize(("path", "key"), READS)
async def test_a_signed_out_caller_gets_401(
    async_client: httpx.AsyncClient, db_async: AsyncSession, path: str, key: str
) -> None:
    _ = key
    response = await async_client.get(await _url(db_async, path))
    assert response.status_code == 401


@pytest.mark.usefixtures("encryption_keys")
@pytest.mark.parametrize(("path", "key"), AUDITED)
async def test_a_refused_read_without_the_key_writes_no_audit_row(
    async_client: httpx.AsyncClient, db_async: AsyncSession, path: str, key: str
) -> None:
    _ = key
    reader = await make_user(db_async)
    response = await async_client.get(
        await _url(db_async, path), headers=await mfa_headers(db_async, reader)
    )
    assert response.status_code == 403
    assert await _people_reads(db_async, reader.id) == []


@pytest.mark.usefixtures("encryption_keys")
@pytest.mark.parametrize(("path", "key"), AUDITED)
async def test_a_refused_read_without_mfa_writes_no_audit_row(
    async_client: httpx.AsyncClient, db_async: AsyncSession, path: str, key: str
) -> None:
    reader = await make_user(db_async)
    role, _ = await make_role_with_permission(db_async, key)
    reader.roles = [role]
    await db_async.commit()
    response = await async_client.get(
        await _url(db_async, path),
        headers=await mfa_headers(db_async, reader, verified=False),
    )
    assert response.status_code == 403
    assert await _people_reads(db_async, reader.id) == []


@pytest.mark.usefixtures("encryption_keys")
@pytest.mark.parametrize(("path", "key"), AUDITED)
async def test_audit_rows_carry_no_names_emails_or_usernames(
    async_client: httpx.AsyncClient, db_async: AsyncSession, path: str, key: str
) -> None:
    """ADR-0070: the people_read row holds ids and counts. Give the reader and the
    person being read names and usernames a leak would show, then check every column
    of the row."""
    tag = uuid.uuid4().hex[:10]
    reader = await make_user(db_async)
    reader.first_name, reader.last_name = f"Rita{tag}", f"Reader{tag}"
    reader.username = f"reader_{tag}"
    role, _ = await make_role_with_permission(db_async, key)
    reader.roles = [role]
    person = await make_user(db_async)
    person.first_name, person.last_name = f"Pauline{tag}", f"Person{tag}"
    person.username = f"person_{tag}"
    target_role, _ = await make_role_with_permission(db_async, "roster.view")
    await assign_role(db_async, user=person, role=target_role)
    await db_async.commit()

    response = await async_client.get(
        API + path.format(role=target_role.id, person=person.id),
        headers=await mfa_headers(db_async, reader),
    )
    assert response.status_code == 200, response.text
    entries = await _people_reads(db_async, reader.id)
    assert len(entries) == 1
    row = {
        c.name: str(getattr(entries[0], c.name)) for c in AuditEntry.__table__.columns
    }
    dumped = repr(row)
    for secret in (
        reader.email,
        reader.username,
        reader.first_name,
        reader.last_name,
        person.email,
        person.username,
        person.first_name,
        person.last_name,
    ):
        assert secret not in dumped


# Neighbouring writes: the holder has every read key and nothing else, so each write
# must refuse on the key it needs (or on the superuser check), change nothing, and
# write no audit row. ``{role}``, ``{person}`` and ``{assignment}`` are filled per test.
NEIGHBOUR_WRITES = (
    pytest.param(
        "POST",
        "/auth/admin/roles",
        {"name": "ROLE_NEW"},
        ERROR_PERMISSION_DENIED,
        id="create-role",
    ),
    pytest.param(
        "PATCH",
        "/auth/admin/roles/{role}",
        {"name": "ROLE_RENAMED"},
        ERROR_PERMISSION_DENIED,
        id="update-role",
    ),
    pytest.param(
        "DELETE",
        "/auth/admin/roles/{role}",
        None,
        ERROR_PERMISSION_DENIED,
        id="delete-role",
    ),
    pytest.param(
        "POST",
        "/auth/admin/role-assignments",
        {},
        ERROR_INSUFFICIENT_PRIVILEGES,
        id="grant-role-assignment",
    ),
    pytest.param(
        "DELETE",
        "/auth/admin/role-assignments/{assignment}",
        None,
        ERROR_INSUFFICIENT_PRIVILEGES,
        id="revoke-role-assignment",
    ),
    pytest.param(
        "PUT",
        "/auth/admin/people/{person}/roles/{role}",
        None,
        ERROR_INSUFFICIENT_PRIVILEGES,
        id="grant-role-link",
    ),
    pytest.param(
        "DELETE",
        "/auth/admin/people/{person}/roles/{role}",
        None,
        ERROR_INSUFFICIENT_PRIVILEGES,
        id="revoke-role-link",
    ),
    pytest.param(
        "POST",
        "/auth/access-reviews/{assignment}",
        {},
        ERROR_PERMISSION_DENIED,
        id="record-access-review",
    ),
    pytest.param(
        "POST",
        "/auth/permissions",
        {},
        ERROR_PERMISSION_DENIED,
        id="create-permission",
    ),
    pytest.param(
        "PUT",
        "/hr/setup/roles/{role}",
        {},
        ERROR_INSUFFICIENT_PRIVILEGES,
        id="edit-role-permission-bundle",
    ),
)


async def _write_state(db: AsyncSession) -> tuple[object, ...]:
    roles = sorted((r.id, r.name) for r in (await db.scalars(select(Role))).all())
    permissions = await db.scalar(select(func.count()).select_from(Permission))
    assignments = sorted(
        str(a.id) for a in (await db.scalars(select(UserRoleAssignment))).all()
    )
    reviews = await db.scalar(select(func.count()).select_from(AccessReview))
    audit = await db.scalar(select(func.count()).select_from(AuditEntry))
    return (roles, permissions, assignments, reviews, audit)


@pytest.mark.usefixtures("encryption_keys")
@pytest.mark.parametrize(("method", "path", "body", "detail"), NEIGHBOUR_WRITES)
async def test_holding_every_read_key_does_not_open_a_neighbouring_write(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    method: str,
    path: str,
    body: dict[str, str] | None,
    detail: str,
) -> None:
    target_role, _ = await make_role_with_permission(db_async, "roster.view")
    person = await make_user(db_async)
    assignment = await assign_role(db_async, user=person, role=target_role)
    holder = await _headers(db_async, *sorted(NEW_KEYS | {PICKER}))
    before = await _write_state(db_async)

    response = await async_client.request(
        method,
        API
        + path.format(role=target_role.id, person=person.id, assignment=assignment.id),
        headers=holder,
        json=body,
    )

    assert response.status_code == 403, response.text
    assert response.json()["detail"] == detail
    assert await _write_state(db_async) == before
