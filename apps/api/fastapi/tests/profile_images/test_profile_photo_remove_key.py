"""Removing someone's profile photo has its own key (#3424).

``DELETE /profile-images/org/{user_id}`` needs ``hr.profile_photo.remove`` and no longer
``hr.employment.manage``. Default roles holding the broad key hold the new one, and
migration ``hrprofilephotoremove20270112`` copies it to existing roles (see
``tests/test_hr_profile_photo_remove_migration.py``).
"""

from collections.abc import Iterator

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import RoleAssignmentScope
from src.auth.permissions import (
    DEFAULT_ROLES,
    LATE_BUNDLE_KEYS,
    PROFILE_PHOTO_REMOVE_KEY,
    SCOPE_BOUNDED_KEYS,
)
from src.baseline.console_guard import TRUSTED
from src.exceptions import AppException
from src.hr import service
from src.hr.schemas import EmploymentUpdate
from src.storage import service as storage
from tests.factories import (
    assign_role,
    make_department,
    make_employee,
    make_role_with_permission,
    make_user,
)
from tests.organisations.support import headers_for
from tests.profile_images.test_profile_images import URL, FakeStore, _with_photo

BROAD = "hr.employment.manage"


@pytest.fixture(autouse=True)
def store(monkeypatch: pytest.MonkeyPatch) -> Iterator[FakeStore]:
    from src.profile_images import service as photo_service

    monkeypatch.setattr(photo_service, "RECONCILE_DELAY_SECONDS", 0)
    fake = FakeStore()
    monkeypatch.setattr(storage, "storage_service", fake)
    return fake


def _bundle_keys() -> dict[str, set[str]]:
    keys = {name: set(bundle) for name, (_d, bundle) in DEFAULT_ROLES.items()}
    for role_name, key in LATE_BUNDLE_KEYS:
        keys[role_name].add(key)
    return keys


def test_every_default_role_holding_the_broad_key_holds_the_photo_key() -> None:
    holders = {n: k for n, k in _bundle_keys().items() if BROAD in k}
    assert "hr-admin" in holders
    for name, keys in holders.items():
        assert PROFILE_PHOTO_REMOVE_KEY in keys, name


def test_no_default_role_holds_the_photo_key_without_the_broad_key() -> None:
    for name, keys in _bundle_keys().items():
        if PROFILE_PHOTO_REMOVE_KEY in keys:
            assert BROAD in keys, name


def test_the_photo_key_reads_scope_like_the_broad_key() -> None:
    assert {BROAD, PROFILE_PHOTO_REMOVE_KEY} <= SCOPE_BOUNDED_KEYS


async def _hr_in(db: AsyncSession, department_id: str, *keys: str):
    hr = await make_user(db)
    role, _ = await make_role_with_permission(db, *keys)
    await assign_role(
        db,
        user=hr,
        role=role,
        scope=RoleAssignmentScope.DEPARTMENT,
        department_id=department_id,
    )
    return hr


async def _person_in(db: AsyncSession, client: httpx.AsyncClient, department_id: str):
    person = await _with_photo(client, db)
    await make_employee(db, user=person, department_id=department_id)
    return person


async def test_a_role_with_the_old_key_but_not_the_new_one_cannot_remove_a_photo(
    async_client: httpx.AsyncClient, db_async: AsyncSession, store: FakeStore
) -> None:
    department = await make_department(db_async, "photo_key_old")
    person = await _person_in(db_async, async_client, department.id)
    manager = await _hr_in(db_async, department.id, BROAD)

    refused = await async_client.delete(
        f"{URL}/org/{person.id}", headers=headers_for(manager)
    )
    assert refused.status_code == 403
    assert len(store.objects) == 3

    # ... and still edits employment, which the broad key keeps.
    await service.update_employment_for_user(
        session=db_async,
        current_user=manager,
        target_user_id=person.id,
        employment_update=EmploymentUpdate.model_validate({"job_title": "Officer"}),
        console_guard=TRUSTED,
    )


async def test_a_role_with_only_the_new_key_removes_a_photo_but_edits_nothing_else(
    async_client: httpx.AsyncClient, db_async: AsyncSession, store: FakeStore
) -> None:
    department = await make_department(db_async, "photo_key_new")
    person = await _person_in(db_async, async_client, department.id)
    remover = await _hr_in(db_async, department.id, PROFILE_PHOTO_REMOVE_KEY)

    with pytest.raises(AppException) as refused:
        await service.update_employment_for_user(
            session=db_async,
            current_user=remover,
            target_user_id=person.id,
            employment_update=EmploymentUpdate.model_validate({"job_title": "Officer"}),
            console_guard=TRUSTED,
        )
    assert refused.value.status_code == 403

    removed = await async_client.delete(
        f"{URL}/org/{person.id}", headers=headers_for(remover)
    )
    assert removed.status_code == 204
    assert store.objects == {}


async def test_the_photo_key_stays_within_the_department_it_was_given_for(
    async_client: httpx.AsyncClient, db_async: AsyncSession, store: FakeStore
) -> None:
    home = await make_department(db_async, "photo_key_home")
    other = await make_department(db_async, "photo_key_other")
    person = await _person_in(db_async, async_client, home.id)
    elsewhere = await _hr_in(db_async, other.id, BROAD, PROFILE_PHOTO_REMOVE_KEY)

    refused = await async_client.delete(
        f"{URL}/org/{person.id}", headers=headers_for(elsewhere)
    )
    assert refused.status_code == 403
    assert len(store.objects) == 3
