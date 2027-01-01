"""Tell GMS staff about warning lifecycle changes (bell and email).

Called from ``service`` inside the lifecycle transaction, before its commit, so a
rolled-back publish never notifies. Recipients and delivery live in
``src.notifications.gms``; only real (Actual) warnings notify, never tests or
exercises.
"""

import logging
import uuid
from collections.abc import Collection

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src import warning_sheets as words
from src.auth import access
from src.auth.models import User
from src.notifications import gms
from src.notifications import service as notification_service
from src.utils.datetime import utc_now

from .leading import (
    has_started,
    note_on_other_parts,
    part_to_tell,
)
from .models import (
    CapAlert,
    CapMessageType,
    CapScope,
    CapStatus,
)
from .publish.content import (
    format_time,
    infos_of,
    joined_headlines,
    note_on_ended,
    withdrawal,
    withdrawn_by,
)
from .transitions import EVER_PUBLISHED_STATES

logger = logging.getLogger(__name__)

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
    info = part_to_tell(await infos_of(session, alert.id), utc_now())
    return info.headline if info else alert.identifier


async def _what_changed(
    session: AsyncSession, alert: CapAlert, about: CapAlert | None
) -> tuple[str, str, str]:
    """The headline of a changed warning, and what the text below it adds: its start when
    that is still to come, and a word on its other parts. A long title is cut, so
    nothing of this stands in it. Of ``about``, the warning a Cancel ended, what was in
    effect at that moment."""
    infos = [] if about else await infos_of(session, alert.id)
    ended = await withdrawn_by(session, alert, about=about)
    label = withdrawal(ended)
    if not infos and ended:
        note = note_on_ended(ended)
        return joined_headlines(ended), f" {note}" if note else "", label
    now = utc_now()
    info = part_to_tell(infos, now)
    if info is None:
        return (about or alert).identifier, "", label
    more = []
    if not has_started(info, now):
        more.append(f" It starts {format_time(info.effective)}.")
    if note := note_on_other_parts(infos, info, now):
        more.append(f" {note}")
    return f"{label}: {info.headline}" if label else info.headline, "".join(more), label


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
    told, more, label = await _what_changed(session, alert, about)
    if label:
        action = "changed"
        more += f" {words.CHECK}."
    return await gms.tell(
        session,
        gms.WARNING_CHANGED,
        staff,
        {
            "action": action,
            "headline": told,
            "identifier": alert.identifier,
            "more": more,
        },
        link_path=gms.alert_link(alert.identifier, alert.id, public=is_public(alert)),
        entity_type="cap_alert",
        entity_id=str(alert.id),
        dedupe_key=f"{gms.WARNING_CHANGED}:{alert.id}",
        exclude=(actor.id,),
    )


async def notify_review_requested(
    *,
    session: AsyncSession,
    alert: CapAlert,
    actor: User,
    ineligible_authors: Collection[uuid.UUID],
) -> int:
    """Ask people who can read and approve the submitted warning."""
    on_duty, _covered = await gms.duty_roster(session)
    configured = await notification_service.effective_recipients(
        session,
        event_key=gms.REVIEW_REQUESTED,
        organisation_id=gms.organisation_id(),
        recipients=(),
    )
    holders = await gms.permission_holders(session, ("cap.alert.approve",))
    staff = await gms.gms_staff(session)
    candidates = (holders | staff | on_duty | configured | {actor.id}) - set(
        ineligible_authors
    )
    readers = await access.users_holding_org_wide_key(
        session, candidates, "cap.alert.read"
    )
    approvers = await access.users_holding_org_wide_key(
        session, readers, "cap.alert.approve"
    )
    superusers = await session.scalars(
        select(User.id).where(
            User.id.in_(candidates),
            User.is_active.is_(True),
            User.is_superuser.is_(True),
        )
    )
    eligible = approvers | set(superusers)
    # Prefer colleagues. Someone who can approve their own submission can be
    # the only person available to do it.
    colleagues = eligible - {actor.id}
    reviewers = ((colleagues & on_duty) or colleagues or eligible) | (
        configured & colleagues
    )
    if not reviewers:
        logger.warning("No eligible reviewers for a warning review request")
        return 0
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
        group_key="cap",
        recipients_only=True,
    )
