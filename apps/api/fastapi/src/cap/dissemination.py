"""Per-warning dissemination log and post-event review (#4104).

The warning framework asks GMS to record which channels a warning went out on,
when and who did it, and to leave a review note once the warning closes. Both are
append-only. Each action has its own permission key; a colleague's sign-off is
never required. Writes are audited like every other CAP action. Whoever may read an
entry also reads the name of the person who recorded it.
"""

import logging
import uuid
from collections.abc import Iterable
from datetime import UTC, datetime, timedelta

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import load_only

from src.auth import placeholders
from src.auth import service as auth_service
from src.auth.models import User
from src.auth.policy import require_permission
from src.cap.common import _record_audit
from src.cap.exceptions import (
    CapAlertNotFoundError,
    CapDisseminationTimeError,
    CapStateError,
)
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
from src.utils.datetime import utc_now
from src.utils.timezones import GRENADA, utc_to_local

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
# Room for a phone or computer whose clock runs a little fast.
CLOCK_SLACK = timedelta(minutes=5)
FORMER_STAFF = "Former staff member"


def _recorder_name(user: User) -> str | None:
    """First and last name, as on a weather product byline (#3423), never an email.

    A sign-up with no first name stores the start of its email address there, in
    lower case, and keeps it when the address changes or a last name is added. So a
    first name without a capital letter is left out, and so is a typed-in address.
    """
    if placeholders.is_placeholder_email(user.email):
        return FORMER_STAFF
    if auth_service.name_is_placeholder(user):
        return None
    first, last = user.first_name.strip(), user.last_name.strip()
    if first == first.lower():
        first = ""
    name = f"{first} {last}".strip()
    return None if "@" in name else name or None


async def _recorder_names(
    session: AsyncSession, user_ids: Iterable[uuid.UUID | None]
) -> dict[uuid.UUID | None, str | None]:
    ids = {user_id for user_id in user_ids if user_id is not None}
    if not ids:
        return {}
    users = await session.scalars(
        select(User)
        .options(load_only(User.first_name, User.last_name, User.email))
        .where(User.id.in_(ids))
    )
    return {user.id: _recorder_name(user) for user in users}


def _entry_public(
    entry: CapDisseminationEntry, name: str | None
) -> CapDisseminationEntryPublic:
    public = CapDisseminationEntryPublic.model_validate(entry, from_attributes=True)
    return public.model_copy(update={"recorded_by_name": name})


def _review_public(
    review: CapPostEventReview, name: str | None
) -> CapPostEventReviewPublic:
    public = CapPostEventReviewPublic.model_validate(review, from_attributes=True)
    return public.model_copy(update={"recorded_by_name": name})


def _check_time(*, when: datetime, published_at: datetime | None) -> None:
    """Refuse a time that cannot be right; an entry cannot be corrected later.

    The desk's time field has no seconds, so the whole minute of publication counts.
    Rows from before ``published_at`` was stored have nothing to compare with.
    ``when`` keeps its own offset: near year 1 or 9999 it has no UTC form.
    """
    if when > utc_now().replace(tzinfo=UTC) + CLOCK_SLACK:
        raise CapDisseminationTimeError("in the future")
    if published_at is None:
        return
    if when < published_at.replace(second=0, microsecond=0, tzinfo=UTC):
        local = utc_to_local(published_at, GRENADA).strftime("%d %b %Y, %H:%M")
        raise CapDisseminationTimeError(
            f"before this warning was published ({local} Grenada time)"
        )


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
    names = await _recorder_names(
        session,
        [
            *(entry.recorded_by_user_id for entry in entries),
            *(review.recorded_by_user_id for review in reviews),
        ],
    )
    return CapDisseminationLogPublic(
        alert_id=alert_id,
        entries=[_entry_public(e, names.get(e.recorded_by_user_id)) for e in entries],
        reviews=[_review_public(r, names.get(r.recorded_by_user_id)) for r in reviews],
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
    _check_time(when=payload.disseminated_at, published_at=alert.published_at)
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
    return _entry_public(entry, _recorder_name(current_user))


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
    return _review_public(review, _recorder_name(current_user))
