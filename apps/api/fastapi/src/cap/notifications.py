"""Tell GMS staff about warning lifecycle changes (bell and email).

Called from ``service`` inside the lifecycle transaction, before its commit, so a
rolled-back publish never notifies. Recipients and delivery live in
``src.notifications.gms``; only real (Actual) warnings notify, never tests or
exercises.
"""

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from src.notifications import gms
from src.utils.datetime import utc_now

from .common import _as_naive
from .leading import has_started, other_parts, part_to_tell, part_withdrawn
from .models import (
    CapAlert,
    CapInfo,
    CapMessageType,
    CapScope,
    CapStatus,
)
from .publish.content import format_time
from .transitions import EVER_PUBLISHED_STATES

ACTIONS = {
    CapMessageType.ALERT: "issued",
    CapMessageType.UPDATE: "updated",
    CapMessageType.CANCEL: "cancelled",
}


def is_public(alert: CapAlert) -> bool:
    """Whether the anonymous public lookup finds this alert."""
    return (
        alert.scope == CapScope.PUBLIC
        and alert.lifecycle_state in EVER_PUBLISHED_STATES
    )


async def headline(session: AsyncSession, alert: CapAlert) -> str:
    """The headline to tell once, or the identifier when there is none."""
    info = part_to_tell(await _infos_of(session, alert), utc_now())
    return info.headline if info else alert.identifier


async def _infos_of(session: AsyncSession, alert: CapAlert) -> list[CapInfo]:
    infos = await session.scalars(select(CapInfo).where(CapInfo.alert_id == alert.id))
    return list(infos.all())


async def _what_changed(
    session: AsyncSession, alert: CapAlert, about: CapAlert | None
) -> str:
    """The headline of a changed warning, with its start when that is still to come and
    a word on its other parts. Of ``about``, the warning a Cancel ended, what was in
    effect at that moment."""
    infos = await _infos_of(session, about or alert)
    if about is None:
        now = utc_now()
        info = part_to_tell(infos, now)
    else:
        now = _as_naive(about.expired_at or alert.sent)
        info = part_withdrawn(infos, now)
    if info is None:
        return (about or alert).identifier
    more = []
    if about is None and not has_started(info, now):
        more.append(f"from {format_time(info.effective)}")
    if other_parts(infos, info, now):
        more.append(
            "and its other areas" if about else "other areas have their own level"
        )
    return f"{info.headline} ({'; '.join(more)})" if more else info.headline


async def notify_schema_mismatch(
    *,
    session: AsyncSession,
    alert: CapAlert,
    problem: str,
    action: str,
) -> int:
    """A warning went out with a CAP format problem: tell the duty supervisor.

    The person who published is not excluded: an emergency publish is usually made
    by the duty supervisor, and they must still hear that the XML did not conform.
    """
    recipients = await gms.duty_or_holders(session, gms.CAP_DUTY_PERMISSIONS)
    return await gms.tell(
        session,
        gms.CAP_FORMAT_PROBLEM,
        recipients,
        {
            "action": action,
            "headline": await headline(session, alert),
            "identifier": alert.identifier,
            "problem": problem[:300],
        },
        link_path=gms.alert_link(alert.identifier, alert.id, public=is_public(alert)),
        entity_type="cap_alert",
        entity_id=str(alert.id),
        dedupe_key=f"cap-format-problem:{alert.id}:{action}",
    )


async def notify_warning_changed(
    *,
    session: AsyncSession,
    alert: CapAlert,
    actor: User,
    about: CapAlert | None = None,
) -> int:
    """Issued, updated or cancelled: all GMS staff except the person who did it.

    ``about`` names the alert whose headline to quote when ``alert`` carries none
    (a cancellation message has no information block of its own).
    """
    if alert.status != CapStatus.ACTUAL:
        return 0
    action = ACTIONS.get(alert.msg_type)
    if action is None:
        # Ack and Error messages are protocol traffic, not a warning change.
        return 0
    staff = await gms.gms_staff(session)
    return await gms.tell(
        session,
        gms.WARNING_CHANGED,
        staff,
        {
            "action": action,
            "headline": await _what_changed(session, alert, about),
            "identifier": alert.identifier,
        },
        link_path=gms.alert_link(alert.identifier, alert.id, public=is_public(alert)),
        entity_type="cap_alert",
        entity_id=str(alert.id),
        dedupe_key=f"{gms.WARNING_CHANGED}:{alert.id}",
        exclude=(actor.id,),
    )


async def notify_review_requested(
    *, session: AsyncSession, alert: CapAlert, actor: User
) -> int:
    """A warning was submitted: approvers on duty (else every approver) can review."""
    if alert.status != CapStatus.ACTUAL:
        return 0
    # Approvers, not cap.alert.review holders: this asks the people who can approve
    # (split of review from approve, #3424, keeps today's recipients).
    reviewers = await gms.duty_or_holders(session, ("cap.alert.approve",))
    return await gms.tell(
        session,
        gms.REVIEW_REQUESTED,
        reviewers,
        {
            "subject": await headline(session, alert),
            "detail": f"Warning {alert.identifier} was submitted for review.",
        },
        link_path=gms.alert_link(alert.identifier, alert.id, public=False),
        entity_type="cap_alert",
        entity_id=str(alert.id),
        exclude=(actor.id,),
        group_key="cap",
    )
