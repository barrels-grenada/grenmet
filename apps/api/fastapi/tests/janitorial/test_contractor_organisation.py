"""Linking a contractor to the organisation that owns its uploads (#2926 slice 1)."""

import asyncio
import logging
from collections.abc import Callable
from datetime import timedelta
from uuid import UUID, uuid4

import httpx
import pytest
from alembic.config import Config
from sqlalchemy import Engine, text, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine
from sqlalchemy.pool import NullPool

from alembic import command
from src.auth.config import auth_settings
from src.auth.models import User
from src.database import async_session_factory
from src.janitorial.exceptions import JanitorialConflict
from src.janitorial.people import schemas as people_schemas
from src.janitorial.people import service as people_service
from src.janitorial.work import photos, qr
from src.janitorial.work import schemas as work_schemas
from src.organisations import service as organisations_service
from src.organisations.models import MembershipRole
from src.storage import service as storage
from src.storage import uploads
from src.storage.models import OrgUpload, UploadStatus
from src.utils.datetime import utc_now
from tests.events.roles import user_with_role
from tests.factories import make_user
from tests.organisations.support import headers_for
from tests.storage.test_uploads import FakeStore
from tests.utils.lock_waits import wait_until_blocked

from .test_cleaner_api import WORK, _roster
from .test_portal_api import BASE, MANAGER, ROOT, Accounts, _user

# Shift-bound visits need the frozen 10:00 clock (opt-in since #3303).
pytestmark = pytest.mark.usefixtures("clock")

# Staff managers who are not scope managers, and a viewer.
STAFF_ONLY = ("janitorial.view", "janitorial.staff.manage")


async def _contractor(client: httpx.AsyncClient, name: str) -> dict[str, object]:
    listed = (await client.get(f"{BASE}/staff")).json()["contractors"]
    return next(row for row in listed if row["name"] == name)


def _put(
    client: httpx.AsyncClient, contractor: dict[str, object], slug: str, **extra: object
) -> object:
    return client.put(
        f"{BASE}/contractors/{contractor['id']}/organisation",
        json={
            "organisationSlug": slug,
            "expectedRevision": contractor["revision"],
            **extra,
        },
    )


@pytest.mark.usefixtures("orgs")
async def test_a_contractor_is_created_with_its_organisation(
    api: Callable[..., httpx.AsyncClient], orgs: dict[str, str]
) -> None:
    async with api(*MANAGER) as client:
        created = await client.post(
            f"{BASE}/contractors",
            json={"name": "CleanCo", "organisationSlug": "cleanco"},
        )
        listed = (await client.get(f"{BASE}/staff")).json()["contractors"]
    assert created.status_code == 201
    assert created.json()["organisationId"] == orgs["cleanco"]
    assert created.json()["organisationSlug"] == "cleanco"
    assert listed[0]["organisationId"] == orgs["cleanco"]


async def test_a_contractor_without_a_slug_has_no_organisation(
    api: Callable[..., httpx.AsyncClient],
) -> None:
    async with api(*MANAGER) as client:
        created = await client.post(f"{BASE}/contractors", json={"name": "CleanCo"})
    assert created.status_code == 201
    assert created.json()["organisationId"] is None
    assert created.json()["organisationSlug"] is None


@pytest.mark.usefixtures("orgs")
async def test_only_scope_managers_and_superusers_may_set_the_organisation(
    api: Callable[..., httpx.AsyncClient],
) -> None:
    async with api(*MANAGER) as client:
        made = (
            await client.post(f"{BASE}/contractors", json={"name": "CleanCo"})
        ).json()
    async with api(*STAFF_ONLY) as client:
        on_create = await client.post(
            f"{BASE}/contractors",
            json={"name": "Other", "organisationSlug": "cleanco"},
        )
        on_put = await _put(client, made, "cleanco")
        plain = await client.post(f"{BASE}/contractors", json={"name": "Plain"})
    async with api("janitorial.view") as client:
        nothing = await _put(client, made, "cleanco")
    assert on_create.status_code == 403
    assert on_put.status_code == 403
    assert plain.status_code == 201  # staff managers still add contractors
    assert nothing.status_code == 403
    async with api(*MANAGER) as client:
        assert (await _contractor(client, "CleanCo"))["organisationId"] is None
        assert (await _contractor(client, "Plain"))["organisationId"] is None


async def test_a_denied_contractor_link_is_logged(
    api: Callable[..., httpx.AsyncClient], caplog: pytest.LogCaptureFixture
) -> None:
    async with api(*MANAGER) as client:
        made = (
            await client.post(f"{BASE}/contractors", json={"name": "CleanCo"})
        ).json()
    caplog.set_level(logging.WARNING)
    async with api(*STAFF_ONLY) as client:
        on_create = await client.post(
            f"{BASE}/contractors",
            json={"name": "Other", "organisationSlug": "cleanco"},
        )
        on_put = await _put(client, made, "cleanco")
    assert (on_create.status_code, on_put.status_code) == (403, 403)
    keys = [
        getattr(r, "permission_key", None)
        for r in caplog.records
        if r.message == "Permission denied"
    ]
    assert keys == ["janitorial.scope.manage"] * 2


async def test_a_superuser_may_link(
    api: Callable[..., httpx.AsyncClient], orgs: dict[str, str]
) -> None:
    async with api(*MANAGER) as client:
        made = (
            await client.post(f"{BASE}/contractors", json={"name": "CleanCo"})
        ).json()
    async with api(superuser=True) as client:
        linked = await _put(client, made, "cleanco")
    assert linked.status_code == 200
    assert linked.json()["organisationId"] == orgs["cleanco"]


@pytest.mark.usefixtures("orgs")
async def test_an_unknown_inactive_or_blank_slug_is_a_422(
    api: Callable[..., httpx.AsyncClient],
) -> None:
    async with api(*MANAGER) as client:
        made = (
            await client.post(f"{BASE}/contractors", json={"name": "CleanCo"})
        ).json()
        unknown = await _put(client, made, "no-such-organisation")
        inactive = await _put(client, made, "closed-cleaners")
        blank = await _put(client, made, "")
        on_create = await client.post(
            f"{BASE}/contractors",
            json={"name": "Other", "organisationSlug": "no-such-organisation"},
        )
        after = await _contractor(client, "CleanCo")
        names = [
            c["name"] for c in (await client.get(f"{BASE}/staff")).json()["contractors"]
        ]
    assert unknown.status_code == 422
    assert inactive.status_code == 422
    assert unknown.json()["detail"] == inactive.json()["detail"]
    assert blank.status_code == 422
    assert on_create.status_code == 422
    assert after["organisationId"] is None
    assert names == ["CleanCo"]  # the refused create left nothing behind


@pytest.mark.usefixtures("orgs")
async def test_one_contractor_per_organisation(
    api: Callable[..., httpx.AsyncClient],
) -> None:
    async with api(*MANAGER) as client:
        first = (
            await client.post(
                f"{BASE}/contractors",
                json={"name": "CleanCo", "organisationSlug": "cleanco"},
            )
        ).json()
        second = (
            await client.post(f"{BASE}/contractors", json={"name": "Other"})
        ).json()
        clash_put = await _put(client, second, "cleanco")
        clash_create = await client.post(
            f"{BASE}/contractors",
            json={"name": "Third", "organisationSlug": "cleanco"},
        )
        again = await _put(client, first, "cleanco")  # same link: no change
        moved = await _put(client, second, "other-cleaners")
    assert clash_put.status_code == 409
    assert clash_create.status_code == 409
    assert again.status_code == 200
    assert again.json()["revision"] == first["revision"]
    assert moved.status_code == 200
    async with api(*MANAGER) as client:
        names = [
            c["name"] for c in (await client.get(f"{BASE}/staff")).json()["contractors"]
        ]
    assert names == ["CleanCo", "Other"]


@pytest.mark.usefixtures("orgs")
async def test_a_stale_revision_is_a_409_and_an_unknown_contractor_a_404(
    api: Callable[..., httpx.AsyncClient],
) -> None:
    async with api(*MANAGER) as client:
        made = (
            await client.post(f"{BASE}/contractors", json={"name": "CleanCo"})
        ).json()
        stale = await client.put(
            f"{BASE}/contractors/{made['id']}/organisation",
            json={"organisationSlug": "cleanco", "expectedRevision": 7},
        )
        missing = await client.put(
            f"{BASE}/contractors/{uuid4()}/organisation",
            json={"organisationSlug": "cleanco", "expectedRevision": 1},
        )
    assert stale.status_code == 409
    assert missing.status_code == 404


async def test_linking_is_recorded_in_the_history(
    api: Callable[..., httpx.AsyncClient],
    orgs: dict[str, str],
    fresh_weather_engine: Engine,
) -> None:
    async with api(*MANAGER) as client:
        made = (
            await client.post(f"{BASE}/contractors", json={"name": "CleanCo"})
        ).json()
        linked = await _put(client, made, "cleanco")
    assert linked.json()["revision"] == made["revision"] + 1
    with fresh_weather_engine.begin() as connection:
        rows = list(
            connection.execute(
                text(
                    "SELECT action, changes FROM change_events "
                    "WHERE entity = 'contractor' ORDER BY revision"
                )
            )
        )
    assert [row[0] for row in rows] == ["created", "organisation_linked"]
    assert rows[1][1] == {"organisation_id": [None, orgs["cleanco"]]}


async def test_after_linking_the_cleaner_can_attach_a_photo(
    api: Callable[..., httpx.AsyncClient],
    accounts: Accounts,
    orgs: dict[str, str],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def usable(*_a: object, **_k: object) -> bool:
        return True

    monkeypatch.setattr(uploads, "file_is_usable", usable)
    ids = await _roster(api, accounts)
    async with api(*WORK, user_id=ids["maria"]) as client:
        before = (await client.get(f"{BASE}/me/photo-upload")).json()
        visit = (
            await client.post(
                f"{BASE}/me/visits", json={"qrToken": qr.sign_area("GND-A0010")}
            )
        ).json()["id"]
        refused = await client.post(
            f"{BASE}/me/visits/{visit}/photos", json={"fileId": str(uuid4())}
        )
    async with api(*MANAGER) as client:
        contractor = await _contractor(client, "CleanCo")
        assert (await _put(client, contractor, "cleanco")).status_code == 200
    async with api(*WORK, user_id=ids["maria"]) as client:
        after = (await client.get(f"{BASE}/me/photo-upload")).json()
        attached = await client.post(
            f"{BASE}/me/visits/{visit}/photos", json={"fileId": str(uuid4())}
        )
    assert before == {"ready": False, "organisationId": None}
    assert refused.status_code == 409
    assert after == {"ready": True, "organisationId": orgs["cleanco"]}
    assert attached.status_code == 201
    assert attached.json()["organisationId"] == orgs["cleanco"]


async def test_the_link_cannot_change_once_photos_exist(
    api: Callable[..., httpx.AsyncClient],
    accounts: Accounts,
    orgs: dict[str, str],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def usable(*_a: object, **_k: object) -> bool:
        return True

    monkeypatch.setattr(uploads, "file_is_usable", usable)
    ids = await _roster(api, accounts)
    async with api(*MANAGER) as client:
        contractor = await _contractor(client, "CleanCo")
        linked = (await _put(client, contractor, "cleanco")).json()
    async with api(*WORK, user_id=ids["maria"]) as client:
        visit = (
            await client.post(
                f"{BASE}/me/visits", json={"qrToken": qr.sign_area("GND-A0010")}
            )
        ).json()["id"]
        await client.post(
            f"{BASE}/me/visits/{visit}/photos", json={"fileId": str(uuid4())}
        )
    async with api(*MANAGER) as client:
        refused = await _put(client, linked, "third-cleaners")
        same = await _put(client, linked, "cleanco")
        other = await _contractor(client, "Other Cleaners")
        free = await _put(client, other, "other-cleaners")
        kept = await _contractor(client, "CleanCo")
    assert refused.status_code == 409
    assert same.status_code == 200  # repeating the current link is not a change
    assert free.status_code == 200  # a contractor with no photos is unaffected
    assert kept["organisationId"] == orgs["cleanco"]
    assert kept["organisationLocked"] is True
    assert free.json()["organisationLocked"] is False


async def test_the_database_itself_refuses_a_second_contractor_for_an_organisation(
    api: Callable[..., httpx.AsyncClient], fresh_weather_engine: Engine
) -> None:
    async with api(*MANAGER) as client:
        await client.post(f"{BASE}/contractors", json={"name": "CleanCo"})
        await client.post(f"{BASE}/contractors", json={"name": "Other"})
    with fresh_weather_engine.begin() as connection:
        connection.execute(
            text(
                "UPDATE contractors SET organisation_id = 'org-x' WHERE name = 'CleanCo'"
            )
        )
    with pytest.raises(IntegrityError), fresh_weather_engine.begin() as connection:
        connection.execute(
            text(
                "UPDATE contractors SET organisation_id = 'org-x' WHERE name = 'Other'"
            )
        )
    with fresh_weather_engine.begin() as connection:  # empty values never collide
        connection.execute(text("UPDATE contractors SET organisation_id = NULL"))


async def test_the_freeze_follows_the_photos_not_where_cleaners_work_now(
    api: Callable[..., httpx.AsyncClient],
    accounts: Accounts,
    orgs: dict[str, str],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def usable(*_a: object, **_k: object) -> bool:
        return True

    monkeypatch.setattr(uploads, "file_is_usable", usable)
    ids = await _roster(api, accounts)
    async with api(*MANAGER) as client:
        contractor = await _contractor(client, "CleanCo")
        assert (await _put(client, contractor, "cleanco")).status_code == 200
    async with api(*WORK, user_id=ids["maria"]) as client:
        visit = (
            await client.post(
                f"{BASE}/me/visits", json={"qrToken": qr.sign_area("GND-A0010")}
            )
        ).json()["id"]
        await client.post(
            f"{BASE}/me/visits/{visit}/photos", json={"fileId": str(uuid4())}
        )
    async with api(*MANAGER) as client:
        staff = (await client.get(f"{BASE}/staff")).json()
        maria = next(
            row for row in staff["staff"] if row["userId"] == str(ids["maria"])
        )
        other = next(
            row for row in staff["contractors"] if row["name"] == "Other Cleaners"
        )
        moved = await client.patch(
            f"{BASE}/staff/{maria['id']}",
            json={
                "contractorId": other["id"],
                "role": maria["role"],
                "badgeNo": maria["badgeNo"],
                "active": True,
                "expectedRevision": maria["revision"],
            },
        )
        assert moved.status_code == 200, moved.text
        # CleanCo now has no cleaners, but its organisation still owns the photo.
        stays = await _put(
            client, await _contractor(client, "CleanCo"), "third-cleaners"
        )
        # Other Cleaners employs Maria now, yet owns no photos, so it is not frozen.
        free = await _put(client, other, "other-cleaners")
        kept = await _contractor(client, "CleanCo")
    assert stays.status_code == 409
    assert free.status_code == 200
    assert kept["organisationId"] == orgs["cleanco"]


@pytest.mark.usefixtures("orgs")
async def test_an_organisation_without_janitorial_is_refused(
    api: Callable[..., httpx.AsyncClient],
) -> None:
    async with api(*MANAGER) as client:
        made = (
            await client.post(f"{BASE}/contractors", json={"name": "CleanCo"})
        ).json()
        on_put = await _put(client, made, "plain-bakery")
        on_create = await client.post(
            f"{BASE}/contractors",
            json={"name": "Other", "organisationSlug": "plain-bakery"},
        )
        after = await _contractor(client, "CleanCo")
    assert on_put.status_code == 422
    async with api(*MANAGER) as client:
        unknown = await _put(client, after, "no-such-organisation")
    # Same answer as an unknown slug, so slugs cannot be probed.
    assert on_put.json()["detail"] == unknown.json()["detail"]
    assert on_create.status_code == 422
    assert after["organisationId"] is None


async def _complete_upload(
    db: AsyncSession, organisation_id: str, creator: UUID
) -> UUID:
    upload_id = uuid4()
    now = utc_now()
    db.add(
        OrgUpload(
            id=upload_id,
            organisation_id=organisation_id,
            app="janitorial",
            purpose="janitorial-photo",
            object_key=(
                f"org/{organisation_id}/janitorial/janitorial-photo/{upload_id}.jpg"
            ),
            content_type="image/jpeg",
            size_bytes=10,
            status=UploadStatus.COMPLETE.value,
            created_by_user_id=creator,
            created_at=now,
            expires_at=now + timedelta(minutes=15),
            completed_at=now,
        )
    )
    await db.commit()
    return upload_id


async def test_a_user_outside_the_linked_organisation_cannot_start_an_upload_for_it(
    api: Callable[..., httpx.AsyncClient],
    orgs: dict[str, str],
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Real storage routes, real token: a cleaner who is not a member of the
    # contractor's organisation cannot begin an upload there.
    async with api(*MANAGER) as client:
        made = (
            await client.post(f"{BASE}/contractors", json={"name": "CleanCo"})
        ).json()
        assert (await _put(client, made, "cleanco")).status_code == 200
    monkeypatch.setattr(storage, "storage_service", FakeStore())
    outsider = await make_user(db_async)
    member = await make_user(db_async)
    await organisations_service.add_member(
        db_async,
        organisation_id=orgs["cleanco"],
        user_id=member.id,
        role=MembershipRole.MEMBER,
    )
    await db_async.commit()
    body = {
        "app": "janitorial",
        "purpose": "janitorial-photo",
        "content_type": "image/png",
        "size_bytes": 1234,
    }

    async def start(user: User) -> httpx.Response:
        return await async_client.post(
            "/api/v1/storage/uploads",
            json=body,
            headers=headers_for(user, orgs["cleanco"]),
        )

    refused = await start(outsider)
    allowed = await start(member)
    # Storage hides an organisation from non-members: 404, never an upload ticket.
    assert refused.status_code == 404, refused.text
    assert allowed.status_code == 201, allowed.text  # control: a member may


async def test_only_the_cleaners_own_upload_in_the_contractors_organisation_attaches(
    api: Callable[..., httpx.AsyncClient],
    accounts: Accounts,
    orgs: dict[str, str],
    db_async: AsyncSession,
) -> None:
    # Real completed upload rows, nothing mocked: storage's own check decides.
    ids = await _roster(api, accounts)
    async with api(*MANAGER) as client:
        contractor = await _contractor(client, "CleanCo")
        assert (await _put(client, contractor, "cleanco")).status_code == 200
    colleague = await make_user(db_async)
    cleaner = await make_user(db_async)
    # Give the real account the cleaner's id so the upload can be hers.
    await db_async.execute(
        update(User).where(User.id == cleaner.id).values(id=ids["maria"])
    )
    await db_async.commit()
    elsewhere = await _complete_upload(db_async, orgs["other-cleaners"], ids["maria"])
    not_hers = await _complete_upload(db_async, orgs["cleanco"], colleague.id)
    hers = await _complete_upload(db_async, orgs["cleanco"], ids["maria"])
    async with api(*WORK, user_id=ids["maria"]) as client:
        visit = (
            await client.post(
                f"{BASE}/me/visits", json={"qrToken": qr.sign_area("GND-A0010")}
            )
        ).json()["id"]
        sent = {
            name: await client.post(
                f"{BASE}/me/visits/{visit}/photos", json={"fileId": str(file_id)}
            )
            for name, file_id in (
                ("elsewhere", elsewhere),
                ("not_hers", not_hers),
                ("hers", hers),
            )
        }
    assert sent["elsewhere"].status_code == 422  # another organisation's upload
    assert sent["not_hers"].status_code == 422  # started by someone else
    assert sent["hers"].status_code == 201  # control: the same checks let hers in


async def test_an_attach_in_flight_holds_the_link_until_it_commits(
    api: Callable[..., httpx.AsyncClient],
    accounts: Accounts,
    orgs: dict[str, str],
    fresh_weather_engine: Engine,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Two sessions: the attach has read the contractor's organisation and waits in
    storage; a PUT started meanwhile waits for it, then sees the photo and is refused,
    so no photo can end up owned by an organisation the contractor has left."""
    entered, gate = asyncio.Event(), asyncio.Event()

    async def slow_storage(*_a: object, **_k: object) -> bool:
        entered.set()
        await gate.wait()
        return True

    ids = await _roster(api, accounts)
    async with api(*MANAGER) as client:
        contractor = await _contractor(client, "CleanCo")
        linked = (await _put(client, contractor, "cleanco")).json()
    async with api(*WORK, user_id=ids["maria"]) as client:
        visit = (
            await client.post(
                f"{BASE}/me/visits", json={"qrToken": qr.sign_area("GND-A0010")}
            )
        ).json()["id"]
    monkeypatch.setattr(uploads, "file_is_usable", slow_storage)
    engine = create_async_engine(
        fresh_weather_engine.url.set(drivername="postgresql+asyncpg"),
        poolclass=NullPool,
    )
    async with (
        AsyncSession(engine, expire_on_commit=False) as attach_session,
        AsyncSession(engine, expire_on_commit=False) as link_session,
        async_session_factory() as main,
    ):
        attach = asyncio.create_task(
            photos.attach_to_visit(
                attach_session,
                _user(*WORK, user_id=ids["maria"]),
                UUID(visit),
                work_schemas.PhotoAttach(fileId=uuid4()),
            )
        )
        await asyncio.wait_for(entered.wait(), 10)
        link = asyncio.create_task(
            people_service.set_contractor_organisation(
                link_session,
                main,
                _user(*MANAGER),
                UUID(linked["id"]),
                people_schemas.ContractorOrganisationSet(
                    organisationSlug="third-cleaners",
                    expectedRevision=linked["revision"],
                ),
            )
        )
        await wait_until_blocked(session_factory=lambda: AsyncSession(engine))
        waiting = not link.done()
        gate.set()
        photo = await attach
        with pytest.raises(JanitorialConflict):
            await link
    await engine.dispose()
    assert waiting  # the PUT could not overtake the attach
    assert photo.organisationId == orgs["cleanco"]
    async with api(*MANAGER) as client:
        assert (await _contractor(client, "CleanCo"))["organisationId"] == orgs[
            "cleanco"
        ]


async def test_only_scope_managers_see_the_organisation_link(
    api: Callable[..., httpx.AsyncClient], orgs: dict[str, str]
) -> None:
    async with api(*MANAGER) as client:
        made = (
            await client.post(
                f"{BASE}/contractors",
                json={"name": "CleanCo", "organisationSlug": "cleanco"},
            )
        ).json()
    for keys in (("janitorial.view",), STAFF_ONLY):
        async with api(*keys) as client:
            seen = await _contractor(client, "CleanCo")
        assert seen["organisationId"] is None
        assert seen["organisationSlug"] is None
        assert seen["organisationLocked"] is False
    async with api(*MANAGER) as client:
        seen = await _contractor(client, "CleanCo")
    assert made["organisationId"] == orgs["cleanco"]
    assert seen["organisationId"] == orgs["cleanco"]
    assert seen["organisationSlug"] == "cleanco"


def test_the_migration_refuses_duplicate_organisations_with_a_clear_message(
    fresh_weather_engine: Engine,
) -> None:
    config = Config(str(ROOT / "src/janitorial/alembic.ini"))
    config.attributes["expected_database"] = fresh_weather_engine.url.database
    with fresh_weather_engine.begin() as connection:
        config.attributes["connection"] = connection
        command.upgrade(config, "janitorial_0004")
        for name in ("A", "B"):
            connection.execute(
                text(
                    "INSERT INTO contractors (name, created_by, organisation_id) "
                    "VALUES (:name, gen_random_uuid(), 'org-dup')"
                ),
                {"name": name},
            )
        with pytest.raises(RuntimeError, match="org-dup"):
            command.upgrade(config, "head")


def test_the_migration_downgrades_by_dropping_only_the_index(
    fresh_weather_engine: Engine,
) -> None:
    config = Config(str(ROOT / "src/janitorial/alembic.ini"))
    config.attributes["expected_database"] = fresh_weather_engine.url.database
    probe = text(
        "SELECT count(*) FROM pg_indexes WHERE indexname = 'contractors_organisation_id_key'"
    )
    with fresh_weather_engine.begin() as connection:
        config.attributes["connection"] = connection
        command.upgrade(config, "janitorial_0005")
        assert connection.scalar(probe) == 1
        command.downgrade(config, "janitorial_0004")
        assert connection.scalar(probe) == 0
        command.upgrade(config, "janitorial_0005")
        assert connection.scalar(probe) == 1


async def test_the_scope_key_needs_two_step_sign_in_before_it_can_link(
    orgs: dict[str, str],
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """``janitorial.scope.manage`` is elevated (ADR-0080): a holder who has not set up
    two-step verification is stopped at sign-in, before the route runs. Real tokens
    and roles; nothing about the user is overridden. A holder of a standard key gets
    past that check and is refused by the route's own rule instead."""
    monkeypatch.setattr(auth_settings, "AUTH_PRIVILEGED_MFA_MODE", "enforce")
    del orgs  # only its migrated databases are needed
    scope = await user_with_role(db_async, "janitorial-manager")
    staff = await user_with_role(db_async, "janitorial-viewer")
    url = f"{BASE}/contractors/{uuid4()}/organisation"
    body = {"organisationSlug": "cleanco", "expectedRevision": 1}

    elevated = await async_client.put(url, json=body, headers=headers_for(scope))
    standard = await async_client.put(url, json=body, headers=headers_for(staff))

    assert elevated.status_code == 403
    assert "mfa_enrolment_required" in elevated.json()["detail"]
    assert standard.status_code == 403
    assert "mfa_enrolment_required" not in standard.json()["detail"]
