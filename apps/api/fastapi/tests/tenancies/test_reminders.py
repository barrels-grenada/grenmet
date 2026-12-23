import uuid
from datetime import date, timedelta

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.notifications.models import Notification
from src.organisations import service as organisations
from src.organisations.models import Membership, MembershipRole
from src.storage import service as storage
from src.storage.models import OrgUpload, UploadStatus
from src.tenancies import reminders
from src.utils.datetime import utc_now
from src.utils.timezones import local_today
from tests.factories import make_user
from tests.organisations.support import headers_for
from tests.storage.test_uploads import FakeStore

from .support import API, Headers, active, post, world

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


async def told(db: AsyncSession, lease: str, day: date) -> int:
    """Run the job twice on ``day``; how many reminders exist afterwards."""
    counts = []
    for _ in range(2):
        await reminders.send_due(db, today=day)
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
        assert await told(db_async, lease, end - timedelta(days=left)) == expected
    # The end itself is not a fourth threshold.
    assert await told(db_async, lease, end + timedelta(days=3)) == 6


async def test_an_end_date_inside_the_pause_is_still_reported_once(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    h = await world(db_async)
    lease = await active(async_client, h)
    end = local_today() + timedelta(days=65)
    # One message, not three: the thresholds passed long ago are not replayed.
    assert await told(db_async, lease, end + timedelta(days=4)) == 1
    assert await told(db_async, lease, end + timedelta(days=5)) == 1


async def test_renewed_insurance_raises_no_alarm_about_the_old_one(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    h = await world(db_async)
    lease = await active(async_client, h)
    today = local_today()
    await insure(async_client, db_async, h, lease, today + timedelta(days=5))
    await insure(async_client, db_async, h, lease, today + timedelta(days=370))
    assert await told(db_async, lease, today) == 0


async def test_a_file_is_attached_to_a_tenancy_once(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    h = await world(db_async)
    path = f"/leases/{await active(async_client, h)}/attachments"
    body = {"kind": "agreement", "file_id": await upload(db_async, h)}
    await post(async_client, h, path, body)
    twice = await async_client.post(API + path, headers=h, json=body)
    assert twice.status_code == 409
