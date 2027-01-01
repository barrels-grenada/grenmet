"""CAP email channel: one non-transactional email per confirmed subscriber.

Runs as the ``publish.email`` job. Idempotent per (alert, subscriber)
through the outbox ``dedupe_key``, so a retried job never mails anyone twice.
Suppressed addresses are skipped here and again when the outbox sends.
"""

from __future__ import annotations

import logging
from typing import Any

import httpx
from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from src import recipients
from src.cap.models import CapJobEvent
from src.cap.publish.content import AlertContent, load_content, nothing_to_tell
from src.cap.publish.publishers import PublishError, _resolve_alert
from src.email_config import email_settings
from src.notifications import service as notification_service
from src.notifications.models import EmailSuppression
from src.subscriptions import service as subscription_service
from src.subscriptions.constants import CAP_ALERTS_LIST_KEY, MAILING_LISTS
from src.subscriptions.models import ListSubscription, SubscriptionStatus

logger = logging.getLogger(__name__)

TEMPLATE = "cap-alert"
_SUBJECT_LIMIT = 300


def written(content: AlertContent) -> tuple[str, dict[str, Any]]:
    """The subject and what the template says of the warning, the same for every reader.

    Also read right before the send (``cap/mail_check.py``).
    """
    subject = f"{content.label}: {content.headline}"
    if content.withdrawal_action and content.headline.startswith(f"{content.label}:"):
        subject = content.headline
    if len(subject) > _SUBJECT_LIMIT:
        subject = f"{subject[: _SUBJECT_LIMIT - 1]}…"
    return subject, {
        "label": content.label,
        "headline": content.headline,
        "event": content.event,
        "severity": content.severity,
        "urgency": content.urgency,
        "certainty": content.certainty,
        "areas": content.areas,
        "effective": content.effective,
        "expectedFrom": content.expected_from,
        "expires": content.expires,
        "otherParts": content.other_parts,
        "instruction": content.instruction,
        "advice": content.advice,
        "reason": content.reason,
        "alertLink": content.alert_link,
        "capLink": content.cap_link,
    }


async def publish_email(
    *, session: AsyncSession, job: CapJobEvent, http_client: httpx.AsyncClient
) -> dict[str, Any]:
    _ = http_client
    alert = await _resolve_alert(session=session, job=job)
    content = await load_content(session=session, alert=alert)
    if content is None:
        if nothing_to_tell(alert):
            return {"skipped": True, "reason": "no text for people", "kind": job.kind}
        raise PublishError({"error": "alert has no info block to email"})

    subscribers = (
        await session.scalars(
            select(ListSubscription)
            .outerjoin(
                EmailSuppression,
                # New suppressions keep only the keyed hash; legacy rows the address.
                or_(
                    EmailSuppression.email_hash == ListSubscription.email_hash,
                    EmailSuppression.email == ListSubscription.email,
                ),
            )
            .where(
                ListSubscription.list_key == CAP_ALERTS_LIST_KEY,
                ListSubscription.status == SubscriptionStatus.CONFIRMED.value,
                ListSubscription.email.is_not(None),
                EmailSuppression.id.is_(None),
            )
            .order_by(ListSubscription.created_at)
        )
    ).all()
    list_name = MAILING_LISTS[CAP_ALERTS_LIST_KEY].name
    subject, told = written(content)
    queued = 0
    held = 0
    for subscription in subscribers:
        if subscription.email is None:  # unreachable after the filter; narrows the type
            continue
        # This job reports fan-out before the worker drains the email outbox.
        hold = recipients.held("broadcast", email=subscription.email)
        created = await notification_service.enqueue_email_once(
            session=session,
            skip_reason=recipients.HELD if hold else None,
            to_email=subscription.email,
            subject=subject,
            dedupe_key=f"cap-mail:{alert.id}:{subscription.id}",
            template=TEMPLATE,
            props={
                "projectName": email_settings.PROJECT_NAME,
                "listName": list_name,
                **told,
                "unsubscribeLink": subscription_service.unsubscribe_link(
                    subscription.id
                ),
            },
        )
        if not created:
            continue
        if hold:
            held += 1
        else:
            queued += 1
    logger.info(
        "CAP alert emails queued",
        extra={"queued": queued, "subscribers": len(subscribers)},
    )
    result: dict[str, Any] = {
        "queued": queued,
        "already_queued": len(subscribers) - held - queued,
        "subscribers": len(subscribers),
    }
    if held:
        result.update(
            held=held, reason=recipients.HELD, skipped=held == len(subscribers)
        )
    return result
