"""Grant a role bundle and record a finished upload."""

import uuid
from datetime import timedelta

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from src.models import BaseModel
from src.organisations.models import Membership, MembershipGrant, new_grant_id
from src.storage.models import OrgUpload, UploadStatus
from src.utils.datetime import utc_now


async def grant(db: AsyncSession, org_id: str, user: User, role_key: str) -> None:
    membership = await db.scalar(
        select(Membership).where(
            Membership.organisation_id == org_id, Membership.user_id == user.id
        )
    )
    assert membership is not None
    db.add(
        MembershipGrant(
            id=new_grant_id(),
            membership_id=membership.id,
            organisation_id=org_id,
            role_key=role_key,
            granted_at=utc_now(),
        )
    )
    await db.commit()


async def upload(db: AsyncSession, org_id: str, user: User) -> uuid.UUID:
    upload_id = uuid.uuid4()
    now = utc_now()
    db.add(
        OrgUpload(
            id=upload_id,
            organisation_id=org_id,
            app="inspections",
            purpose="inspection-photo",
            object_key=f"org/{org_id}/inspections/inspection-photo/{upload_id}.jpg",
            content_type="image/jpeg",
            size_bytes=1000,
            status=UploadStatus.COMPLETE.value,
            created_by_user_id=user.id,
            created_at=now,
            expires_at=now + timedelta(minutes=15),
        )
    )
    await db.commit()
    return upload_id


class OrderChanged(BaseModel):
    """``workorders.order_changed`` as agreed with work orders (#4864)."""

    organisation_id: str
    source_kind: str
    source_id: str
    request_id: str
    order_id: str | None = None
    order_number: str | None = None
    status: str
    version: int | None = None
    reason: str | None = None
    repaired_by: uuid.UUID | None = None
