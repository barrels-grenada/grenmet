import uuid
from datetime import date, timedelta

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.notifications.models import Notification
from src.organisations import service as organisations
from src.organisations.models import (
    Membership,
    MembershipRole,
    OrganisationStatus,
    PlatformOrganisation,
)
from src.storage import service as storage
from src.storage.models import OrgUpload, UploadStatus
from src.tenancies import jobs, reminders
from src.utils import timezones
from src.utils.datetime import utc_now
from src.utils.timezones import local_today
from tests.factories import make_user
from tests.organisations.support import headers_for
from tests.storage.test_uploads import FakeStore

from .support import API, ROLES, Headers, active, colleague, post, world

pytestmark = pytest.mark.asyncio


async def upload(db: AsyncSession, h: Headers, *, complete: bool = True) -> str:
    org = h["X-Barrels-Organisation"]
    user = await db.scalar(
        select(Membership.user_id).where(Membership.organisation_id == org)
    )
    file_id = uuid.uuid4()
    now = utc_now()
    db.add(
        OrgUpload(
            id=file_id,
            organisation_id=org,
            app="tenancies",
            purpose="tenancy-document",
            object_key=f"org/{org}/tenancies/tenancy-document/{file_id}.jpg",
            content_type="image/jpeg",
            size_bytes=1000,
            created_by_user_id=user,
            status=(UploadStatus.COMPLETE if complete else UploadStatus.PENDING).value,
            created_at=now,
            expires_at=now + timedelta(minutes=15),
        )
    )
    await db.commit()
    return str(file_id)


async def test_no_private_links_or_uploads_for_unassigned_owner(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(storage, "storage_service", FakeStore())
    h = await world(db_async)
    org = h["X-Barrels-Organisation"]
    file_id = await upload(db_async, h)
    owner = await make_user(db_async)
    await organisations.add_member(
        db_async, organisation_id=org, user_id=owner.id, role=MembershipRole.OWNER
    )
    await db_async.commit()
    other = headers_for(owner, org)
    url = "/api/v1/storage/files/" + file_id
    assert (await async_client.get(url, headers=h)).status_code == 200
    assert (await async_client.get(url, headers=other)).status_code == 404
    ticket = await async_client.post(
        "/api/v1/storage/uploads",
        headers=other,
        json={
            "app": "tenancies",
            "purpose": "tenancy-document",
            "content_type": "image/jpeg",
            "size_bytes": 100,
        },
    )
    assert ticket.status_code == 403


async def test_finishing_an_upload_needs_the_key_too(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    store = FakeStore()
    monkeypatch.setattr(storage, "storage_service", store)
    h = await world(db_async)
    file_id = await upload(db_async, h, complete=False)
    url = f"/api/v1/storage/uploads/{file_id}/complete"
    for role in ("key-desk", "document-withdrawal"):
        other = await colleague(db_async, h, role)
        refused = await async_client.post(url, headers=other)
        assert refused.status_code == 403
        assert "manages your organisation's roles" in refused.text
    row = await db_async.get(OrgUpload, uuid.UUID(file_id), populate_existing=True)
    assert row is not None
    assert row.status == UploadStatus.PENDING.value
    # With the key the answer is about the file: nothing was uploaded yet.
    writer = await colleague(db_async, h, "documents")
    assert (await async_client.post(url, headers=writer)).status_code == 409


async def test_insurance_filter_and_private_finished_uploads_only(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    h, other = await world(db_async), await world(db_async)
    path = f"/leases/{await active(async_client, h)}/attachments"
    query = API + "/leases?uninsured=true"
    today = local_today()
    assert (await async_client.get(query, headers=h)).json()["count"] == 1
    data = {"kind": "insurance", "expiry_date": str(today + timedelta(days=10))}
    for file_id in (
        await upload(db_async, other),
        await upload(db_async, h, complete=False),
    ):
        result = await async_client.post(
            API + path, headers=h, json={**data, "file_id": file_id}
        )
        assert result.status_code == 422
    await post(
        async_client,
        h,
        path,
        {
            **data,
            "file_id": await upload(db_async, h),
            "expiry_date": str(today - timedelta(days=1)),
        },
    )
    assert (await async_client.get(query, headers=h)).json()["count"] == 1
    await post(async_client, h, path, {**data, "file_id": await upload(db_async, h)})
    assert (await async_client.get(query, headers=h)).json()["count"] == 0


async def told(db: AsyncSession, h: Headers, lease: str, day: date) -> int:
    """Run the job twice on ``day``; how many reminders exist afterwards."""
    counts = []
    for _ in range(2):
        await reminders.send_due(db, h["X-Barrels-Organisation"], today=day)
        await db.commit()
        rows = (
            await db.scalars(
                select(Notification).where(Notification.entity_id == lease)
            )
        ).all()
        counts.append(len(rows))
    assert counts[0] == counts[1]
    return counts[1]


async def insure(
    client: httpx.AsyncClient, db: AsyncSession, h: Headers, lease: str, until: date
) -> None:
    await post(
        client,
        h,
        f"/leases/{lease}/attachments",
        {
            "kind": "insurance",
            "file_id": await upload(db, h),
            "expiry_date": str(until),
        },
    )


async def test_each_threshold_once_also_after_ten_days_pause(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    h = await world(db_async)
    lease = await active(async_client, h)
    today = local_today()
    end = today + timedelta(days=65)
    await insure(async_client, db_async, h, lease, end)
    # Tenancy and insurance end in 65 days: two reminders for each threshold.
    for left, expected in ((61, 0), (60, 2), (31, 2), (21, 4), (8, 4), (7, 6), (0, 6)):
        assert await told(db_async, h, lease, end - timedelta(days=left)) == expected
    # The end itself is not a fourth threshold.
    assert await told(db_async, h, lease, end + timedelta(days=3)) == 6


async def test_an_end_date_inside_the_pause_is_still_reported_once(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    h = await world(db_async)
    lease = await active(async_client, h)
    end = local_today() + timedelta(days=65)
    # One message, not three: the thresholds passed long ago are not replayed.
    assert await told(db_async, h, lease, end + timedelta(days=4)) == 1
    assert await told(db_async, h, lease, end + timedelta(days=5)) == 1


async def test_renewed_insurance_raises_no_alarm_about_the_old_one(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    h = await world(db_async)
    lease = await active(async_client, h)
    today = local_today()
    await insure(async_client, db_async, h, lease, today + timedelta(days=5))
    await insure(async_client, db_async, h, lease, today + timedelta(days=370))
    assert await told(db_async, h, lease, today) == 0


async def test_a_mistyped_insurance_is_refused_or_withdrawn(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    h = await world(db_async)
    lease = await active(async_client, h)
    path = f"/leases/{lease}/attachments"
    today = local_today()
    # The 28th exists in every month, so the anniversary always exists too.
    limit = date(today.year + 5, today.month, min(today.day, 28))
    body = {"kind": "insurance", "file_id": await upload(db_async, h)}
    far = await async_client.post(
        API + path,
        headers=h,
        json={**body, "expiry_date": str(limit + timedelta(days=4))},
    )
    assert far.status_code == 422
    assert "Check the year" in far.text
    wrong = await post(async_client, h, path, {**body, "expiry_date": str(limit)})
    await insure(async_client, db_async, h, lease, today + timedelta(days=5))
    query = API + "/leases?uninsured=true"
    # The wrong date hides the certificate that really runs out in five days.
    assert await told(db_async, h, lease, today) == 0

    url = f"{path}/{wrong['id']}/withdraw"
    empty = await async_client.post(API + url, headers=h, json={"reason": " "})
    assert empty.status_code == 422
    elsewhere = await async_client.post(
        API + f"/leases/{uuid.uuid4()}/attachments/{wrong['id']}/withdraw",
        headers=h,
        json={"reason": "Wrong year"},
    )
    assert elsewhere.status_code == 404
    gone = await post(async_client, h, url, {"reason": "Wrong year"})
    assert gone["withdrawn_at"]
    twice = await async_client.post(API + url, headers=h, json={"reason": "Again"})
    assert twice.status_code == 409
    assert await told(db_async, h, lease, today) == 1

    # It stays on the list, and the same file can come back with the right date.
    rows = (await async_client.get(API + path, headers=h)).json()["data"]
    assert [row["withdrawn_reason"] for row in rows] == ["Wrong year", None]
    for row in rows[1:]:
        await post(async_client, h, f"{path}/{row['id']}/withdraw", {"reason": "Sold"})
    assert (await async_client.get(query, headers=h)).json()["count"] == 1
    right = {**body, "expiry_date": str(today + timedelta(days=300))}
    await post(async_client, h, path, right)
    assert (await async_client.get(query, headers=h)).json()["count"] == 0


async def test_reminders_reach_only_the_people_with_that_role(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    h = await world(db_async)
    org = h["X-Barrels-Organisation"]
    others = tuple(role for role in ROLES if role != "reminders")
    await colleague(db_async, h, *others)
    owner = await make_user(db_async)
    await organisations.add_member(
        db_async, organisation_id=org, user_id=owner.id, role=MembershipRole.OWNER
    )
    await db_async.commit()
    lease = await active(async_client, h)
    today = local_today()
    await colleague(db_async, h, "reminders")
    # The two members with the role, not the owner or the member with all the others.
    assert await told(db_async, h, lease, today + timedelta(days=10)) == 2

    organisation = await db_async.get(PlatformOrganisation, org)
    assert organisation is not None
    organisation.status = OrganisationStatus.SUSPENDED.value
    await db_async.commit()
    assert await told(db_async, h, lease, today + timedelta(days=60)) == 2
    assert org not in await reminders.organisations(db_async)


async def test_one_failing_organisation_does_not_stop_the_others(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    pair = [await world(db_async) for _ in range(2)]
    leases = {h["X-Barrels-Organisation"]: await active(async_client, h) for h in pair}
    broken, healthy = sorted(leases)
    day = local_today() + timedelta(days=10)
    real = reminders.send_due

    async def send(session: AsyncSession, org: str, *, today: date) -> int:
        told = await real(session, org, today=today)
        if org == broken:
            raise ValueError("broken after its messages were written")
        return told

    async def both(_session: AsyncSession) -> list[str]:
        return [broken, healthy]

    monkeypatch.setattr(reminders, "send_due", send)
    monkeypatch.setattr(reminders, "organisations", both)
    monkeypatch.setattr(timezones, "local_today", lambda: day)
    with pytest.raises(RuntimeError, match="1 organisation"):
        await jobs.send_tenancy_reminders({})
    found = await db_async.scalars(
        select(Notification.entity_id).where(
            Notification.entity_id.in_(leases.values())
        )
    )
    assert set(found) == {leases[healthy]}


async def test_a_file_is_attached_to_a_tenancy_once(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    h = await world(db_async)
    path = f"/leases/{await active(async_client, h)}/attachments"
    body = {"kind": "agreement", "file_id": await upload(db_async, h)}
    await post(async_client, h, path, body)
    twice = await async_client.post(API + path, headers=h, json=body)
    assert twice.status_code == 409
