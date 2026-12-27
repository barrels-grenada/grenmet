"""Name and contact of a report go after the organisation's period; the photo stays (#1878)."""

from datetime import timedelta
from typing import Any

import httpx
import pytest
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit.models import AuditEntry
from src.cases import report_public_router, report_retention
from src.cases.hazard_models import PublicReport
from src.organisations.models import OrganisationStatus, PlatformOrganisation
from src.storage import service as storage
from src.storage.models import OrgUpload
from src.utils.datetime import utc_now
from tests.cases.hazard_support import Crew, make_crew
from tests.cases.test_cases_safety import API
from tests.cases.test_public_reports import (
    Shelf,
    good,
    jpeg_with_camera_data,
    open_place,
    send,
)

pytestmark = pytest.mark.asyncio

SETTINGS = f"{API}/report-settings"
REPORTS = f"{API}/reports"


@pytest.fixture
def shelf(monkeypatch: pytest.MonkeyPatch) -> Shelf:
    shelf = Shelf()
    monkeypatch.setattr(storage.storage_service, "put_object", shelf.put_object)
    monkeypatch.setattr(storage.storage_service, "delete_object", shelf.delete_object)
    return shelf


@pytest.fixture(autouse=True)
def no_turnstile(monkeypatch: pytest.MonkeyPatch) -> None:
    async def fake(*_a: Any, **_k: Any) -> None:
        return None

    monkeypatch.setattr(report_public_router, "require_turnstile", fake)


async def report_sorted(
    client: httpx.AsyncClient,
    db: AsyncSession,
    crew: Crew,
    code: str,
    *,
    months_ago: float | None,
    photo: bool = True,
    where: str | None = None,
) -> str:
    """One report through the public form, then marked sorted ``months_ago`` ago
    (never sorted when None)."""
    sent = await send(
        client,
        code,
        good(words="Strange noise from the tug", **({"where": where} if where else {})),
        photo=jpeg_with_camera_data() if photo else None,
    )
    assert sent.status_code == 202, sent.text
    row = (
        await db.scalars(
            select(PublicReport).order_by(PublicReport.created_at.desc()).limit(1)
        )
    ).one()
    if months_ago is not None:
        await db.execute(
            text(
                "UPDATE cases.public_report SET status = 'closed', "
                "close_reason = 'done', sorted_by = :u, sorted_at = :t WHERE id = :i"
            ),
            {
                "u": crew.owner.id,
                "t": utc_now() - timedelta(days=30.5 * months_ago),
                "i": row.id,
            },
        )
        await db.commit()
    return str(row.id)


async def fresh(db: AsyncSession, report_id: str) -> PublicReport:
    return (
        await db.scalars(
            select(PublicReport)
            .where(PublicReport.id == report_id)
            .execution_options(populate_existing=True)
        )
    ).one()


async def test_the_period_defaults_to_twelve_months_and_is_set_through_the_settings(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    crew = await make_crew(db_async)
    owner = crew.h(crew.owner)
    assert (await async_client.get(SETTINGS, headers=owner)).json()[
        "contact_kept_months"
    ] == 12
    for bad in (0, 61):
        refused = await async_client.put(
            SETTINGS,
            headers=owner,
            json={
                "allow_public": True,
                "allow_anonymous": False,
                "contact_kept_months": bad,
            },
        )
        assert refused.status_code == 422
    put = await async_client.put(
        SETTINGS,
        headers=owner,
        json={"allow_public": True, "allow_anonymous": False, "contact_kept_months": 3},
    )
    assert put.json()["contact_kept_months"] == 3
    # Not sent: unchanged.
    again = await async_client.put(
        SETTINGS, headers=owner, json={"allow_public": True, "allow_anonymous": True}
    )
    assert again.json()["contact_kept_months"] == 3


async def test_a_report_sorted_longer_ago_than_the_period_loses_name_and_contact_only(
    async_client: httpx.AsyncClient, db_async: AsyncSession, shelf: Shelf
) -> None:
    crew = await make_crew(db_async)
    code = await open_place(async_client, crew)
    old = await report_sorted(async_client, db_async, crew, code, months_ago=13)
    recent = await report_sorted(async_client, db_async, crew, code, months_ago=11)
    await db_async.execute(
        text("UPDATE cases.public_report SET created_at = :t WHERE id = :i"),
        {"t": utc_now() - timedelta(days=30.5 * 20), "i": recent},
    )  # long on the way, but the months count from sorting
    waiting = await report_sorted(async_client, db_async, crew, code, months_ago=None)
    assert len(shelf.objects) == 3

    result = await report_retention.remove_expired_contacts(db_async)
    assert result.removed == 1

    gone = await fresh(db_async, old)
    assert (gone.reporter_name, gone.reporter_contact) == (None, None)
    assert gone.photo_file_id is not None
    assert gone.photo_digest is not None
    assert gone.contact_removed_at is not None
    assert gone.words == "Strange noise from the tug"
    assert gone.status == "closed"
    assert len(shelf.objects) == 3
    assert shelf.deleted == []
    for kept in (recent, waiting):
        row = await fresh(db_async, kept)
        assert row.reporter_name == "Test Person"
        assert row.photo_file_id is not None
        assert row.contact_removed_at is None
    # Staff can tell "removed" from "none given".
    seen = (
        await async_client.get(f"{REPORTS}/{old}", headers=crew.h(crew.owner))
    ).json()
    assert seen["has_contact"] is False
    assert seen["contact_removed_at"] is not None
    assert seen["photo_file_id"] == str(gone.photo_file_id)
    # A second run finds nothing.
    assert (await report_retention.remove_expired_contacts(db_async)).removed == 0


async def test_the_organisation_s_own_period_decides_also_when_it_is_suspended(
    async_client: httpx.AsyncClient, db_async: AsyncSession, shelf: Shelf
) -> None:
    crew = await make_crew(db_async)
    code = await open_place(async_client, crew)
    owner = crew.h(crew.owner)
    await async_client.put(
        SETTINGS,
        headers=owner,
        json={"allow_public": True, "allow_anonymous": False, "contact_kept_months": 2},
    )
    short = await report_sorted(async_client, db_async, crew, code, months_ago=3)
    await async_client.put(
        SETTINGS,
        headers=owner,
        json={"allow_public": False, "allow_anonymous": False},
    )
    org = await db_async.get(PlatformOrganisation, crew.org_id)
    assert org is not None
    org.status = OrganisationStatus.SUSPENDED.value
    await db_async.commit()
    result = await report_retention.remove_expired_contacts(db_async)
    assert result.removed == 1
    assert (await fresh(db_async, short)).contact_removed_at is not None
    assert len(shelf.objects) == 1


async def test_an_anonymous_report_past_its_period_is_left_with_its_photo(
    async_client: httpx.AsyncClient, db_async: AsyncSession, shelf: Shelf
) -> None:
    crew = await make_crew(db_async)
    code = await open_place(async_client, crew)
    old = await report_sorted(async_client, db_async, crew, code, months_ago=14)
    await db_async.execute(
        text(
            "UPDATE cases.public_report SET reporter_name = NULL, "
            "reporter_contact = NULL WHERE id = :i"
        ),
        {"i": old},
    )
    await db_async.commit()
    assert (await report_retention.remove_expired_contacts(db_async)).removed == 0
    row = await fresh(db_async, old)
    assert row.photo_file_id is not None
    assert row.contact_removed_at is None
    assert len(shelf.objects) == 1


async def test_a_backlog_larger_than_one_batch_is_cleared_in_one_run(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    crew = await make_crew(db_async)
    code = await open_place(async_client, crew)
    for _ in range(3):
        await report_sorted(
            async_client, db_async, crew, code, months_ago=14, photo=False
        )
    monkeypatch.setattr(report_retention, "BATCH_SIZE", 2)
    result = await report_retention.remove_expired_contacts(db_async)
    assert (result.removed, result.batches) == (3, 2)


async def test_staff_can_still_remove_the_photo_after_the_period(
    async_client: httpx.AsyncClient, db_async: AsyncSession, shelf: Shelf
) -> None:
    crew = await make_crew(db_async)
    code = await open_place(async_client, crew)
    old = await report_sorted(async_client, db_async, crew, code, months_ago=14)
    await report_retention.remove_expired_contacts(db_async)
    assert len(shelf.objects) == 1
    erased = await async_client.post(
        f"{REPORTS}/{old}/erase",
        headers=crew.h(crew.owner),
        json={"reason": "A face is in the photo"},
    )
    assert erased.status_code == 200, erased.text
    row = await fresh(db_async, old)
    assert (row.photo_file_id, row.photo_digest, row.words) == (None, None, None)
    assert shelf.objects == {}
    assert await db_async.scalar(select(OrgUpload.id).limit(1)) is None


async def test_erase_keeps_a_photo_something_else_still_points_at(
    async_client: httpx.AsyncClient, db_async: AsyncSession, shelf: Shelf
) -> None:
    crew = await make_crew(db_async)
    code = await open_place(async_client, crew)
    first = await report_sorted(async_client, db_async, crew, code, months_ago=1)
    second = await report_sorted(
        async_client, db_async, crew, code, months_ago=1, photo=False
    )
    photo = (await fresh(db_async, first)).photo_file_id
    await db_async.execute(
        text("UPDATE cases.public_report SET photo_file_id = :p WHERE id = :i"),
        {"p": photo, "i": second},
    )
    await db_async.commit()

    async def erase(report_id: str) -> None:
        erased = await async_client.post(
            f"{REPORTS}/{report_id}/erase",
            headers=crew.h(crew.owner),
            json={"reason": "A face is in the photo"},
        )
        assert erased.status_code == 200, erased.text

    await erase(first)
    assert shelf.deleted == []
    assert (await fresh(db_async, first)).photo_file_id is None
    assert (await fresh(db_async, second)).photo_file_id == photo
    assert await db_async.scalar(select(OrgUpload.id).where(OrgUpload.id == photo))
    # The last report that points at it takes it along.
    await erase(second)
    assert len(shelf.deleted) == 1
    assert not await db_async.scalar(select(OrgUpload.id).where(OrgUpload.id == photo))


@pytest.mark.parametrize(("months_ago", "goes"), [(13, True), (11, False)])
async def test_a_report_nobody_sorted_counts_from_its_arrival_and_still_waits(
    months_ago: int,
    goes: bool,
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    shelf: Shelf,
) -> None:
    crew = await make_crew(db_async)
    code = await open_place(async_client, crew)
    waiting = await report_sorted(async_client, db_async, crew, code, months_ago=None)
    await db_async.execute(
        text("UPDATE cases.public_report SET created_at = :t WHERE id = :i"),
        {"t": utc_now() - timedelta(days=30.5 * months_ago), "i": waiting},
    )
    await db_async.commit()
    await report_retention.remove_expired_contacts(db_async)
    row = await fresh(db_async, waiting)
    assert (row.reporter_name is None) is goes
    assert row.photo_file_id is not None
    assert len(shelf.objects) == 1
    assert (row.status, row.words) == ("to_sort", "Strange noise from the tug")
    sorted_later = await async_client.post(
        f"{REPORTS}/{waiting}/sort",
        headers=crew.h(crew.owner),
        json={"outcome": "case", "title": "Noise from a tug"},
    )
    assert sorted_later.status_code == 200, sorted_later.text


@pytest.mark.usefixtures("shelf")
async def test_the_audit_trail_never_holds_name_or_contact_when_written_or_cleared(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    crew = await make_crew(db_async)
    code = await open_place(async_client, crew)
    old = await report_sorted(async_client, db_async, crew, code, months_ago=13)
    await report_retention.remove_expired_contacts(db_async)
    assert (await fresh(db_async, old)).contact_removed_at is not None
    rows = (
        await db_async.scalars(
            select(AuditEntry).where(AuditEntry.record_type == "public_report")
        )
    ).all()
    assert rows  # the clearing itself is on record
    stored = str([row.changes for row in rows])
    for word in ("Test Person", "person@example.com", "Strange noise"):
        assert word not in stored
