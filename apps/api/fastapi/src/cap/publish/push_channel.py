"""CAP browser-push channel: one Web Push per subscribed browser.

Runs as the ``publish.push`` job. Browsers that already received the alert on an
earlier attempt (``job.result["delivered"]``) are not pushed again. A 404/410
removes the subscription; other failures are retried by the dispatcher, and one job
counts at most one of them against a browser (``job.result["tried"]``). Before each
browser its subscription and the state of the warning are read again. A run that is out
of time stops and saves the browser it had reached, as the webhooks do.
"""

from __future__ import annotations

import logging
from dataclasses import replace
from typing import Any

import httpx
from sqlalchemy.ext.asyncio import AsyncSession

from src import recipients
from src.cap.models import CapJobEvent
from src.cap.publish.content import (
    EVERY_AREA_CANCELLED,
    AlertContent,
    load_content,
    nothing_to_tell,
)
from src.cap.publish.in_force import stop_if_withdrawn
from src.cap.publish.publishers import (
    PublishError,
    _prior_delivered,
    _prior_next_hook,
    _prior_tried,
    _resolve_alert,
    _save_progress,
    batch_deadline,
    time_left,
)
from src.db_io import end_transaction
from src.push import service as push_service
from src.push.config import push_settings
from src.subscriptions.constants import CAP_ALERTS_LIST_KEY

logger = logging.getLogger(__name__)

_BODY_LIMIT = 140


def _several(content: AlertContent) -> dict[str, str]:
    """A Cancel that ended several warnings: every hazard, with its areas if they fit."""
    suffix = ""
    if content.withdrawal_action:
        suffix = f". {content.withdrawal_action}."
    elif content.other_parts and content.other_parts.endswith(EVERY_AREA_CANCELLED):
        suffix = f". {EVERY_AREA_CANCELLED}"
    room = _BODY_LIMIT - len(suffix)
    body = "; ".join(content.ended_warnings)
    if len(body) > room:
        body = "; ".join(dict.fromkeys(content.ended_events))
    if len(body) > room:
        body = f"{body[: room - 1]}…"
        suffix = suffix.removeprefix(".")
    return {
        "title": content.label,
        "body": body + suffix,
        "url": content.alert_link,
        "tag": content.identifier[:100],
    }


def build_payload(content: AlertContent) -> dict[str, str]:
    if content.ended_warnings:
        return _several(content)
    other_parts = content.other_parts
    if content.withdrawal_action:
        detail = f"{content.withdrawal_action}. {content.areas}".strip()
    elif content.msg_type == "Cancel":
        detail = f"Cancelled. {content.areas}".strip()
    elif content.ended:
        detail = f"Ended. {content.areas}".strip()
    else:
        detail = content.severity
        if content.starts_later:
            detail += f" from {content.starts_later}"
        if content.expected_from:
            detail += f", expected from {content.expected_from}"
            if other_parts and len(detail) + len(other_parts) + 2 > _BODY_LIMIT:
                other_parts = "Other parts differ. Read the full warning."
        if content.areas:
            detail += f": {content.areas}"
    if other_parts:
        # The list of areas is cut, never the sentence that says there is more.
        room = _BODY_LIMIT - len(other_parts) - 2
        detail = f"{detail[:room].rstrip(' .;,')}. {other_parts}"
    return {
        "title": content.headline[:120],
        "body": detail[:_BODY_LIMIT],
        "url": content.alert_link,
        "tag": content.identifier[:100],
    }


async def publish_push(
    *,
    session: AsyncSession,
    job: CapJobEvent,
    http_client: httpx.AsyncClient,
    deadline: float | None = None,
) -> dict[str, Any]:
    _ = http_client
    if recipients.held("push"):
        return {
            "skipped": True,
            "reason": recipients.HELD,
            "delivered": sorted(_prior_delivered(job.result)),
        }
    if not push_settings.enabled:
        return {"skipped": True, "reason": "web push not configured", "kind": job.kind}
    alert = await _resolve_alert(session=session, job=job)
    content = await load_content(session=session, alert=alert)
    if content is None:
        if nothing_to_tell(alert):
            return {"skipped": True, "reason": "no text for people", "kind": job.kind}
        raise PublishError({"error": "alert has no info block to push"})
    if deadline is None:
        deadline = batch_deadline()

    already = _prior_delivered(job.result)
    delivered: list[str] = list(already)
    # Who had a turn in this job before: a second failure is not counted again, and
    # does not make a run that is out of time go on for free (dispatch._moved_on).
    tried = _prior_tried(job.result)
    removed = 0
    failures: list[dict[str, str]] = []
    stopped_at: str | None = None
    browsers = await push_service.list_subscription_ids(
        session=session, list_key=CAP_ALERTS_LIST_KEY
    )
    # By id, from where the last run stopped, so slow browsers do not hold up the
    # others and the place does not depend on that browser still being there. Those
    # that had a turn without getting the message come last.
    start = _prior_next_hook(job.result) or ""
    waiting = sorted(
        (browser for browser in browsers if str(browser) not in already),
        key=lambda one: (str(one) in tried, str(one) < start, str(one)),
    )
    for index, browser in enumerate(waiting):
        sub_id = str(browser)
        if time_left(deadline) < push_service.SEND_BUDGET_SECONDS:
            failures.append({"subscription_id": sub_id, "error": "time budget reached"})
            stopped_at = sub_id
            break
        await stop_if_withdrawn(session=session, alert_id=alert.id, delivered=delivered)
        subscription = await push_service.get_target(
            session=session, subscription_id=browser
        )
        if subscription is None:
            removed += 1
            continue
        # The words are read with the decision: a message can end during a run.
        await session.refresh(alert, ["lifecycle_state"])
        content = await load_content(session=session, alert=alert) or content
        await end_transaction(session)
        try:
            outcome = await push_service.send(subscription, build_payload(content))
        except Exception as exc:
            # One browser must not hold up the others: a failed turn that does not
            # count against it. The job still ends as failed and is tried again.
            logger.warning(
                "Push send raised for subscription %s: %s",
                sub_id,
                type(exc).__name__,
            )
            outcome = push_service.SendOutcome(ok=False, error=type(exc).__name__)
        if sub_id in tried:
            outcome = replace(outcome, counts=False)
        state = await push_service.record_outcome(
            session=session, subscription=subscription, outcome=outcome
        )
        if state == "held":
            return {"skipped": True, "reason": recipients.HELD, "delivered": delivered}
        if state == "sent":
            delivered.append(sub_id)
        else:
            tried.add(sub_id)
        if state == "removed":
            removed += 1
        elif state == "failed":
            error = outcome.error or "subscription renewed during the send"
            failures.append({"subscription_id": sub_id, "error": error})

        # commit: the outcome and who has the warning are saved together, so a run that
        # is stopped later never sends to this browser again.
        following = str(waiting[index + 1]) if index + 1 < len(waiting) else None
        await _save_progress(session, job, delivered, following, tried)
    if failures:
        raise PublishError(
            {
                "delivered": delivered,
                "tried": sorted(tried),
                "removed": removed,
                "failures": failures,
                "next_hook": stopped_at,
            }
        )
    return {"delivered": delivered, "count": len(delivered), "removed": removed}
