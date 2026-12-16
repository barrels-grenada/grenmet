"""Per-warning dissemination log and post-event review (#4104).

The warning framework asks GMS to record which channels a warning went out on,
when and who did it, and to leave a review note once the warning closes. Both are
append-only. Each action has its own permission key; a colleague's sign-off is
never required. Writes are audited like every other CAP action.
"""

import logging
import uuid
from datetime import UTC

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from src.auth.policy import require_permission
from src.cap.common import _record_audit
from src.cap.exceptions import CapAlertNotFoundError, CapStateError
from src.cap.models import (
    CapAlert,
    CapDisseminationEntry,
    CapLifecycleState,
    CapPostEventReview,
)
from src.cap.schemas import (
    CapDisseminationCreate,
    CapDisseminationEntryPublic,
    CapDisseminationLogPublic,
    CapPostEventReviewCreate,
    CapPostEventReviewPublic,
)

logger = logging.getLogger(__name__)

# A warning can only have gone out once it was published.
DISSEMINATED_STATES = frozenset(
    {
        CapLifecycleState.PUBLISHED,
        CapLifecycleState.EXPIRED,
        CapLifecycleState.CANCELLED,
    }
)
# A review note belongs to a warning that has closed.
CLOSED_STATES = frozenset({CapLifecycleState.EXPIRED, CapLifecycleState.CANCELLED})


async def _alert_or_404(
    *, session: AsyncSession, alert_id: uuid.UUID, for_update: bool = False
) -> CapAlert:
    stmt = select(CapAlert).where(CapAlert.id == alert_id)
    if for_update:
        stmt = stmt.with_for_update().execution_options(populate_existing=True)
    alert = (await session.execute(stmt)).scalars().first()
    if alert is None:
        raise CapAlertNotFoundError()
    return alert


async def get_log(
    *, session: AsyncSession, current_user: User, alert_id: uuid.UUID
) -> CapDisseminationLogPublic:
    require_permission(current_user=current_user, permission_key="cap.alert.read")
    await _alert_or_404(session=session, alert_id=alert_id)
    entries = (
        (
            await session.execute(
                select(CapDisseminationEntry)
                .where(CapDisseminationEntry.alert_id == alert_id)
                .order_by(
                    CapDisseminationEntry.disseminated_at,
                    CapDisseminationEntry.created_at,
                )
            )
        )
        .scalars()
        .all()
    )
    reviews = (
        (
            await session.execute(
                select(CapPostEventReview)
                .where(CapPostEventReview.alert_id == alert_id)
                .order_by(CapPostEventReview.created_at)
            )
        )
        .scalars()
        .all()
    )
    return CapDisseminationLogPublic(
        alert_id=alert_id,
        entries=[
            CapDisseminationEntryPublic.model_validate(e, from_attributes=True)
            for e in entries
        ],
        reviews=[
            CapPostEventReviewPublic.model_validate(r, from_attributes=True)
            for r in reviews
        ],
    )


async def record_dissemination(
    *,
    session: AsyncSession,
    current_user: User,
    alert_id: uuid.UUID,
    payload: CapDisseminationCreate,
) -> CapDisseminationEntryPublic:
    require_permission(
        current_user=current_user, permission_key="cap.dissemination.record"
    )
    alert = await _alert_or_404(session=session, alert_id=alert_id, for_update=True)
    if alert.lifecycle_state not in DISSEMINATED_STATES:
        raise CapStateError("Only a published warning can have a dissemination log.")
    entry = CapDisseminationEntry(
        alert_id=alert.id,
        channel=payload.channel,
        disseminated_at=payload.disseminated_at.astimezone(UTC).replace(tzinfo=None),
        recipient=payload.recipient,
        note=payload.note,
        recorded_by_user_id=current_user.id,
    )
    session.add(entry)
    state = alert.lifecycle_state.value
    _record_audit(
        session=session,
        alert_id=alert.id,
        actor=current_user,
        action="dissemination.record",
        previous_state=state,
        next_state=state,
        note=payload.note,
        payload={
            "channel": payload.channel,
            "disseminated_at": payload.disseminated_at.astimezone(UTC).isoformat(),
        },
    )
    await session.commit()
    await session.refresh(entry)
    logger.info(
        "CAP dissemination recorded",
        extra={"actor_id": str(current_user.id), "subject_id": str(alert.id)},
    )
    return CapDisseminationEntryPublic.model_validate(entry, from_attributes=True)


async def record_post_event_review(
    *,
    session: AsyncSession,
    current_user: User,
    alert_id: uuid.UUID,
    payload: CapPostEventReviewCreate,
) -> CapPostEventReviewPublic:
    require_permission(current_user=current_user, permission_key="cap.postevent.record")
    alert = await _alert_or_404(session=session, alert_id=alert_id, for_update=True)
    if alert.lifecycle_state not in CLOSED_STATES:
        raise CapStateError(
            "A post-event review can be added once the warning has expired or been cancelled."
        )
    review = CapPostEventReview(
        alert_id=alert.id,
        body=payload.body,
        recorded_by_user_id=current_user.id,
    )
    session.add(review)
    state = alert.lifecycle_state.value
    _record_audit(
        session=session,
        alert_id=alert.id,
        actor=current_user,
        action="post_event_review.record",
        previous_state=state,
        next_state=state,
    )
    await session.commit()
    await session.refresh(review)
    logger.info(
        "CAP post-event review recorded",
        extra={"actor_id": str(current_user.id), "subject_id": str(alert.id)},
    )
    return CapPostEventReviewPublic.model_validate(review, from_attributes=True)
