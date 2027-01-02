"""CAP publish side-effect handlers consumed by the worker.

Each handler takes the DB session, the ``CapJobEvent`` being processed, and a shared
httpx client. On any delivery failure it raises ``PublishError`` (details recorded on
the job; the dispatcher marks it FAILED for retry). On success it returns a JSON-able
result dict.

MQTT has no handler and is not queued (see ``src/cap/tasks.py``
NOT_CONFIGURED_CHANNELS). WIS2 (``publish.wis2box``, ``wis2_channel.py``) is queued
only when ``WIS2BOX_CAP_TOPIC_HIERARCHY`` and a wis2box storage target are both set;
it is off by default.
"""

from __future__ import annotations

import asyncio
import json
import logging
import time
import uuid
from collections.abc import Callable
from datetime import UTC, datetime
from itertools import zip_longest
from typing import Any

import httpx
from fastapi.concurrency import run_in_threadpool
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src import recipients, warning_sheets
from src.cap import attachments, webhook_secrets
from src.cap.images import (
    AreaShapes,
    InfoBlock,
    render_area_map,
    render_social_image,
)
from src.cap.leading import expected_from, is_all_clear, strongest_first
from src.cap.levels import matrix_place, read_level
from src.cap.mapping import _as_name_values
from src.cap.models import (
    CapAlert,
    CapArea,
    CapInfo,
    CapIntegrationStatus,
    CapJobEvent,
    CapJobStatus,
    CapLifecycleState,
    CapMessageType,
    CapSettings,
    CapWebhook,
)
from src.cap.pdf import render_warning_pdf
from src.cap.picture import Part, Standing
from src.cap.publish.content import (
    cancellation_groups,
    cancelled_parts,
    joined_headlines,
    withdrawal,
    withdrawn_by,
)
from src.cap.publish.in_force import stop_if_withdrawn
from src.cap.publish.pictures import state_of
from src.db_io import end_transaction
from src.storage.service import StorageNotConfiguredError, storage_service
from src.utils import secret_box
from src.utils.datetime import utc_now
from src.utils.signing import sign_body, sign_timestamped_event
from src.warning_sheets import Issuer, PublishedWarning, WarningPart
from src.webhooks_out import pinned_post
from src.webhooks_out.ssrf import UnsafeTargetError, check_url

logger = logging.getLogger(__name__)


class PublishError(Exception):
    """A publish side-effect failed; ``details`` is recorded on the job."""

    def __init__(self, details: dict[str, Any]) -> None:
        super().__init__(str(details))
        self.details = details


class PublishDeferred(PublishError):
    """Nothing was tried: the job has to wait for another one, and keeps its attempts."""


def _prior_ids(result: object, key: str) -> set[str]:
    if not isinstance(result, dict):
        return set()
    ids = result.get(key, [])
    if not isinstance(ids, list):
        return set()
    return {str(one) for one in ids if one is not None}


def _prior_delivered(result: object) -> set[str]:
    """IDs of webhooks already delivered on a previous attempt (from job.result)."""
    return _prior_ids(result, "delivered")


def _prior_tried(result: object) -> set[str]:
    """IDs of browsers that had a turn in this job without getting the message."""
    return _prior_ids(result, "tried")


#: Client-level timeout for webhook POSTs; ``pinned_post`` also sets 10 s per request.
WEBHOOK_CLIENT_TIMEOUT = httpx.Timeout(connect=5.0, read=10.0, write=10.0, pool=5.0)


def _new_webhook_client() -> httpx.AsyncClient:
    """The client for CAP webhook POSTs: no redirects, no proxy or netrc from the environment.

    Not the shared job client: a receiver's answer never changes how other jobs run.
    Tests replace ``webhook_client_factory`` to inject a mock transport.
    """
    return httpx.AsyncClient(
        follow_redirects=False, trust_env=False, timeout=WEBHOOK_CLIENT_TIMEOUT
    )


webhook_client_factory: Callable[[], httpx.AsyncClient] = _new_webhook_client


#: The worker kills a job after 300 s. A job starts a hook only if that hook can finish
#: inside this budget; the rest wait for the retry (their delivery is saved as it goes).
JOB_BUDGET_SECONDS = 240.0
#: The monotonic clock the job budget is measured on. Tests replace it.
_clock: Callable[[], float] = time.monotonic


def batch_deadline() -> float:
    """When a batch that starts now must stop starting work. The worker cancels the whole
    batch at its job timeout, so a POST that is still running then would be cut short."""
    return _clock() + JOB_BUDGET_SECONDS


def time_left(deadline: float) -> float:
    return deadline - _clock()


def batch_open(deadline: float) -> bool:
    """True while there is time for at least one more hook before ``deadline``."""
    return time_left(deadline) >= HOOK_BUDGET_SECONDS


def _interleave_families(addresses: list[str]) -> list[str]:
    """IPv6 and IPv4 addresses alternate, starting with the family of the first one, so
    the first attempts are not all one family (an unreachable family would then block
    every attempt)."""
    v6 = [address for address in addresses if ":" in address]
    v4 = [address for address in addresses if ":" not in address]
    first_is_v6 = bool(addresses) and ":" in addresses[0]
    pairs = zip_longest(v6, v4) if first_is_v6 else zip_longest(v4, v6)
    return [address for pair in pairs for address in pair if address is not None]


#: How many validated addresses one POST tries before its hook fails. Each attempt may
#: wait the full request timeout, and deliveries run one after another in the job, so
#: the cap bounds how long one hook can hold up the others.
MAX_CONNECT_ATTEMPTS = 3
#: The most one hook can take: every connect attempt times out, then one more request.
HOOK_BUDGET_SECONDS = (MAX_CONNECT_ATTEMPTS + 1) * pinned_post.TIMEOUT_SECONDS


async def _post_to_a_reachable_address(
    client: httpx.AsyncClient,
    *,
    url: str,
    addresses: list[str],
    body: bytes,
    headers: dict[str, str],
) -> httpx.Response:
    """POST to the first validated address that accepts the connection.

    Only a connection that could not be made (refused, unreachable, or timed out while
    connecting) moves on to the next address: the request was not sent then. Any other
    failure ends the attempt, because the receiver may already have the alert and a
    second POST would deliver it twice (#2207). At most ``MAX_CONNECT_ATTEMPTS``
    addresses are tried.
    """
    failure: httpx.TransportError | None = None
    for address in _interleave_families(addresses)[:MAX_CONNECT_ATTEMPTS]:
        try:
            return await pinned_post.post_pinned(
                client, url=url, address=address, body=body, headers=headers
            )
        except (httpx.ConnectError, httpx.ConnectTimeout) as exc:
            failure = exc
    if failure is None:
        # check_url never returns an empty list; refuse rather than send unpinned.
        raise UnsafeTargetError("The host has no validated address")
    raise failure


def _prior_next_hook(result: object) -> str | None:
    """The hook where the previous attempt stopped (its first unattempted hook), from
    job.result. ``None`` when the previous attempt went through every hook."""
    if not isinstance(result, dict):
        return None
    next_hook = result.get("next_hook")
    return str(next_hook) if next_hook is not None else None


def _start_at[T: tuple[Any, ...]](hooks: list[T], next_hook: str | None) -> list[T]:
    """The hook list, starting at the first hook not before ``next_hook`` (ids compare
    like their canonical text) and wrapping. A stopped hook that was deleted is skipped
    to the next one in id order."""
    if next_hook is None:
        return hooks
    start = next((i for i, hook in enumerate(hooks) if hook[0] >= next_hook), 0)
    return hooks[start:] + hooks[:start]


async def _save_progress(
    session: AsyncSession,
    job: CapJobEvent,
    delivered: list[str],
    next_hook: str | None,
    tried: set[str] | None = None,
) -> None:
    """Commit the hooks delivered so far and where the attempt is up to. A job cancelled
    or timed out before it ends keeps them, so its retry does not POST to those hooks
    again, and starts at ``next_hook`` (#2207)."""
    saved: dict[str, object] = {"delivered": list(delivered), "next_hook": next_hook}
    if tried:
        saved["tried"] = sorted(tried)
    # Keep the count of resumed runs: dropping it would reset the 40-round ceiling
    # when a later unexpected error reloads this saved result (#2295).
    previous = job.result
    rounds = previous.get("progress_rounds") if isinstance(previous, dict) else None
    if isinstance(rounds, int) and rounds:
        saved["progress_rounds"] = rounds
    job.result = saved
    session.add(job)
    await session.commit()


def webhook_event_id(job_id: uuid.UUID, hook_id: str) -> str:
    """The id of one delivery (this job to this hook), the same on every retry."""
    return str(uuid.uuid5(job_id, hook_id))


async def _deliver_to_hook(
    *,
    url: str,
    secret_ref: str | None,
    previous_secret_ref: str | None = None,
    body: bytes,
    event_id: str,
) -> httpx.Response | str:
    """The receiver's response, or the failure record for a hook refused before any POST.

    The DNS check and the POST both run inside the caller's hook budget.
    """
    try:
        # Rows written before the save-time guard are checked here, and the POST goes
        # only to addresses that passed this check.
        _parts, addresses = await check_url(url)
    except UnsafeTargetError as exc:
        logger.info("CAP webhook skipped", extra={"reason": str(exc)})
        return "unsafe webhook target"
    # Additive headers (#3396). The timestamp is fresh on each attempt; the event id is
    # stable across retries so a receiver can de-duplicate. Receivers are not yet
    # required to check either.
    timestamp = int(time.time())
    headers = {
        "Content-Type": "application/json",
        "X-Cap-Event-Id": event_id,
        "X-Cap-Timestamp": str(timestamp),
    }
    if secret_ref:
        try:
            key = webhook_secrets.read_signing_secret(secret_ref)
        except secret_box.SecretBoxError:
            # Never send unsigned when a secret was set: skip this receiver.
            return "signing secret unreadable"
        previous_key: str | None = None
        if previous_secret_ref:
            try:
                previous_key = webhook_secrets.read_signing_secret(previous_secret_ref)
            except secret_box.SecretBoxError:
                return "signing secret unreadable"
        # V1 is unchanged byte for byte (#3245). During a rotation it stays signed with
        # the previous secret, the one existing receivers hold; V2 carries both
        # signatures. V2 signs "<timestamp>.<event id>.<body>".
        headers["X-Cap-Signature"] = sign_body(previous_key or key, body)
        headers["X-Cap-Signature-V2"] = sign_timestamped_event(
            key, body, timestamp, event_id, also_valid_secret=previous_key
        )
    # One connection pool per hook. Hooks whose hostnames share an address would
    # otherwise share a pooled TLS connection, and with it the first hook's SNI
    # (#2207). The pool is closed when this hook's POST is done.
    async with webhook_client_factory() as client:
        return await _post_to_a_reachable_address(
            client, url=url, addresses=addresses, body=body, headers=headers
        )


async def publish_webhooks(
    *,
    session: AsyncSession,
    job: CapJobEvent,
    http_client: httpx.AsyncClient,
    deadline: float | None = None,
) -> dict[str, Any]:
    """Deliver the job payload to every ACTIVE CAP webhook (HMAC-signed when a secret is set).

    Each POST goes to an address the SSRF guard validated just before it, with the
    hostname kept for ``Host`` and TLS. The shared ``http_client`` is not used here.
    Each hook's delivery is saved as it finishes. A hook starts only when it can finish
    before ``deadline`` (the batch's, by default this job's own budget); the rest are
    left for the retry. Each hook (its DNS check and its POST) is cut off after
    ``HOOK_BUDGET_SECONDS``. The run stops when the message is cancelled or replaced
    meanwhile. Failure records hold only the error class or the HTTP status, never the
    URL.
    """
    # The event id derives from the job id, so jobs must be persisted first.
    if job.id is None:
        raise ValueError("publish_webhooks needs a persisted job (job.id is None)")
    del http_client  # dispatch passes it to every publisher; this one pins its own
    if recipients.held("webhook"):
        return {
            "skipped": True,
            "reason": recipients.HELD,
            "delivered": sorted(_prior_delivered(job.result)),
        }
    if deadline is None:
        deadline = batch_deadline()
    result = await session.execute(
        select(CapWebhook)
        .where(CapWebhook.status == CapIntegrationStatus.ACTIVE)
        .order_by(CapWebhook.id)
    )
    # Plain values: the loop commits, and nothing below reads the ORM rows again.
    now = utc_now()
    hooks = [
        (
            str(hook.id),
            hook.url,
            hook.secret_ref,
            webhook_secrets.active_previous_secret(hook, now=now),
        )
        for hook in result.scalars().all()
    ]
    # Each attempt starts where the last one stopped (job.result["next_hook"]), so a
    # hook that always times out cannot keep the hooks after it from ever being reached:
    # a retry that used the batch time on slow hooks no longer restarts one position on.
    hooks = _start_at(hooks, _prior_next_hook(job.result))
    body = json.dumps(job.payload, default=str).encode()

    # Idempotent retries: a hook delivered on an earlier attempt (recorded in
    # job.result["delivered"]) is not re-POSTed. Carry the prior successes forward
    # so a partial failure only re-targets the hooks that have not yet received it.
    already_delivered = _prior_delivered(job.result)

    delivered: list[str] = list(already_delivered)
    failures: list[dict[str, str]] = []
    stopped_at: str | None = None
    for index, (hook_id, url, secret_ref, previous_ref) in enumerate(hooks):
        if hook_id in already_delivered:
            continue
        if _clock() + HOOK_BUDGET_SECONDS > deadline:
            # Not enough time left to finish another hook inside the batch: stop, and
            # let the retry start at this hook.
            failures.append({"webhook_id": hook_id, "error": "time budget reached"})
            stopped_at = hook_id
            break
        await stop_if_withdrawn(
            session=session, alert_id=job.alert_id, delivered=delivered
        )
        # No POST waits inside a transaction, the first one included (#2842).
        await end_transaction(session)
        try:
            async with asyncio.timeout(HOOK_BUDGET_SECONDS):
                sent = await _deliver_to_hook(
                    url=url,
                    secret_ref=secret_ref,
                    previous_secret_ref=previous_ref,
                    body=body,
                    event_id=webhook_event_id(job.id, hook_id),
                )
        except Exception as exc:
            failures.append({"webhook_id": hook_id, "error": type(exc).__name__})
        else:
            if isinstance(sent, str):
                failures.append({"webhook_id": hook_id, "error": sent})
            elif sent.is_success:
                delivered.append(hook_id)
            else:
                error = (
                    "redirect not followed"
                    if sent.is_redirect
                    else f"HTTP {sent.status_code}"
                )
                failures.append({"webhook_id": hook_id, "error": error})
        next_index = index + 1
        next_hook = hooks[next_index][0] if next_index < len(hooks) else None
        await _save_progress(session, job, delivered, next_hook)

    if failures:
        raise PublishError(
            {"delivered": delivered, "failures": failures, "next_hook": stopped_at}
        )
    return {"delivered": delivered, "count": len(delivered)}


async def _resolve_alert(*, session: AsyncSession, job: CapJobEvent) -> CapAlert:
    raw_id = job.alert_id or job.payload.get("alert_id")
    if not raw_id:
        raise PublishError({"error": f"{job.kind} requires an alert_id"})
    alert_id = raw_id if isinstance(raw_id, uuid.UUID) else uuid.UUID(str(raw_id))
    alert = await session.get(CapAlert, alert_id)
    if alert is None:
        raise PublishError({"error": f"alert {alert_id} not found"})
    return alert


async def _alert_areas(*, session: AsyncSession, alert_id: uuid.UUID) -> list[CapArea]:
    result = await session.execute(
        select(CapArea)
        .join(CapInfo, CapArea.info_id == CapInfo.id)
        .where(CapInfo.alert_id == alert_id)
        .order_by(CapArea.sequence)
    )
    return list(result.scalars().all())


def map_blocks(
    infos: list[CapInfo], areas: list[CapArea], *, sent: datetime | None = None
) -> list[InfoBlock]:
    """Each info block with its own areas, as the published XML carries them.

    An area's GeoJSON ``geometry`` is left out: it is not written to the CAP XML.
    """
    by_info: dict[uuid.UUID, list[AreaShapes]] = {}
    for area in areas:
        by_info.setdefault(area.info_id, []).append(
            AreaShapes(
                area_desc=area.area_desc,
                polygons=area.polygons,
                multipolygons=area.multipolygons,
                circles=area.circles,
                geocodes=area.geocodes,
            )
        )
    return [
        InfoBlock(
            severity=info.severity.value,
            event=info.event,
            starts=info.onset or info.effective,
            warning_start=(
                (info.effective or sent) if sent and expected_from(info, sent) else None
            ),
            expires=info.expires,
            all_clear="AllClear" in (info.response_types or ()),
            areas=tuple(by_info.get(info.id, ())),
        )
        for info in infos
    ]


async def _infos_in_order(session: AsyncSession, alert_id: uuid.UUID) -> list[CapInfo]:
    found = await session.scalars(
        select(CapInfo).where(CapInfo.alert_id == alert_id).order_by(CapInfo.sequence)
    )
    return list(found.all())


def _aware(moment: datetime) -> datetime:
    """The database keeps naive UTC."""
    return moment if moment.tzinfo else moment.replace(tzinfo=UTC)


def _pdf_part(
    info: CapInfo, block: InfoBlock, *, advice: bool, imported: bool
) -> WarningPart:
    parameters = _as_name_values(info.parameters or [])
    product, colour = read_level(parameters)
    likelihood, impact = matrix_place(
        parameters, info.certainty.value, info.severity.value
    )
    start = block.warning_start or block.starts
    return WarningPart(
        event=info.event,
        headline=info.headline,
        description=info.description,
        instruction=(info.instruction or "") if advice else "",
        product=product.value if product else "",
        colour=colour.value if colour else "",
        likelihood=likelihood,
        impact=impact,
        severity=info.severity.value,
        urgency=info.urgency.value,
        certainty=info.certainty.value,
        language=info.language,
        effective=_aware(info.effective) if info.effective else None,
        starts=_aware(start) if start else None,
        expected_from=(
            _aware(block.starts) if block.warning_start and block.starts else None
        ),
        ends=_aware(block.expires) if block.expires else None,
        areas=tuple(area.area_desc for area in block.areas),
        all_clear=block.all_clear,
        contact=(info.contact or "") if imported else "",
        web=(info.web or "") if imported else "",
    )


async def _issuer(
    session: AsyncSession, alert: CapAlert, infos: list[CapInfo]
) -> Issuer | None:
    """Who wrote an imported warning; None for our own."""
    if alert.import_source is None:
        return None
    if name := next((i.sender_name for i in infos if i.sender_name), None):
        return Issuer(name=name)
    ours = await session.scalar(
        select(CapSettings.sender).order_by(CapSettings.created_at).limit(1)
    )
    if alert.sender == ours and not alert.schema_conformant:
        # The import fills in our own sender when the file has none.
        return Issuer(name="Sender not given")
    return Issuer(name=alert.sender)


# On an Alert or Update the note is for the desk; on these it is what the message says.
_NOTE_IS_PUBLIC = frozenset(
    {CapMessageType.CANCEL, CapMessageType.ACK, CapMessageType.ERROR}
)


async def publish_pdf(
    *, session: AsyncSession, job: CapJobEvent, http_client: httpx.AsyncClient
) -> dict[str, Any]:
    """Render the alert to a PDF and store it in object storage."""
    _ = http_client
    alert = await _resolve_alert(session=session, job=job)
    alert_id = alert.id

    infos = await _infos_in_order(session, alert_id)
    groups = [] if infos else await cancellation_groups(session, alert)
    sources = [source for source, _, _ in groups]
    withdrawn = await withdrawn_by(session, alert)
    ended = withdrawn if infos else []
    for _, parts, _ in groups:
        infos += parts
    areas = [
        area
        for one in [source.id for source in sources] or [alert_id]
        for area in await _alert_areas(session=session, alert_id=one)
    ]
    # The desk's Cancel is not marked imported itself; what it ended is.
    imported = sources and all(source.import_source for source in sources)
    origin = sources[0] if imported else alert
    # The strongest part is on the first page.
    infos = strongest_first(infos)
    blocks = map_blocks(
        infos,
        areas,
        sent=alert.sent
        if alert.msg_type in (CapMessageType.ALERT, CapMessageType.UPDATE)
        else None,
    )
    label = withdrawal(withdrawn)
    warning = PublishedWarning(
        identifier=alert.identifier,
        sent=_aware(alert.sent),
        status=alert.status.value,
        message=alert.msg_type.value,
        reason=(alert.note or "") if alert.msg_type in _NOTE_IS_PUBLIC else "",
        ended=tuple(one.hazard for one in ended),
        borrowed=bool(sources),
        withdraws_all_clear=label == warning_sheets.WITHDRAWN,
        mixed_withdrawal=label == warning_sheets.MIXED,
        parts=tuple(
            _pdf_part(
                info,
                block,
                advice=not sources,
                imported=origin.import_source is not None,
            )
            for info, block in zip(infos, blocks, strict=True)
        ),
        issuer=await _issuer(session, origin, infos),
    )

    # Everything read is in hand: end the transaction before the drawing and the
    # storage write, which take as long as they take (#2842).
    identifier = alert.identifier
    await end_transaction(session)
    pdf_bytes = await run_in_threadpool(render_warning_pdf, warning, blocks)

    key = f"cap/{identifier}.pdf"
    try:
        await run_in_threadpool(
            storage_service.put_object,
            key,
            pdf_bytes,
            content_type="application/pdf",
        )
    except StorageNotConfiguredError:
        return {"skipped": True, "reason": "storage not configured", "kind": job.kind}
    return {
        "pdf_url": attachments.public_url(identifier, "pdf"),
        "bytes": len(pdf_bytes),
    }


_PICTURED = frozenset(
    {CapMessageType.ALERT, CapMessageType.UPDATE, CapMessageType.CANCEL}
)


async def _picture_source(
    *, session: AsyncSession, alert: CapAlert
) -> tuple[list[CapInfo], list[CapArea], str | None]:
    """The blocks to draw; a Cancel without any borrows those of what it ended."""

    infos = await _infos_in_order(session, alert.id)
    if infos:
        own_label = (
            withdrawal(await withdrawn_by(session, alert))
            if alert.msg_type == CapMessageType.CANCEL
            else None
        )
        if (
            alert.lifecycle_state == CapLifecycleState.CANCELLED
            and alert.expired_at
            and any(map(is_all_clear, infos))
        ):
            infos = cancelled_parts(infos, alert.expired_at, sent=alert.sent)
        return infos, await _alert_areas(session=session, alert_id=alert.id), own_label
    areas: list[CapArea] = []
    for warning, parts, _ in await cancellation_groups(session, alert):
        infos += parts
        areas += await _alert_areas(session=session, alert_id=warning.id)
    return infos, areas, None


async def _not_drawn(
    *, session: AsyncSession, job: CapJobEvent, reason: str
) -> dict[str, Any]:
    """Nothing was stored. Over an earlier picture that is a failure: the one kept
    is out of date, and only a failed job offers Retry."""
    earlier = await session.scalar(
        select(CapJobEvent.id)
        .where(
            CapJobEvent.alert_id == job.alert_id,
            CapJobEvent.kind == job.kind,
            CapJobEvent.status == CapJobStatus.SUCCEEDED,
        )
        .limit(1)
    )
    if earlier is not None:
        raise PublishError({"reason": reason, "kind": job.kind})
    return {"skipped": True, "reason": reason, "kind": job.kind}


async def _draw_and_store(
    *,
    session: AsyncSession,
    job: CapJobEvent,
    alert: CapAlert,
    kind: attachments.AttachmentKind,
    draw: Callable[[Standing, datetime], bytes | None],
) -> dict[str, Any]:
    """Draw a picture from what has happened to the warning, and keep it."""
    key = f"cap/{alert.identifier}-{kind}.png"
    now = utc_now()
    stands, shown = await state_of(session=session, alert=alert, now=now)
    size = 0
    for _attempt in range(2):
        # What was read is in hand; no transaction while drawing and storing (#2842).
        # The check at the end of the round reads again, in a new one.
        await end_transaction(session)
        png = await run_in_threadpool(draw, stands, now)
        if png is None:
            return await _not_drawn(session=session, job=job, reason="no area")
        try:
            await run_in_threadpool(
                storage_service.put_object, key, png, content_type="image/png"
            )
        except StorageNotConfiguredError:
            return await _not_drawn(
                session=session, job=job, reason="storage not configured"
            )
        size = len(png)
        # Changed while drawing: draw it again, not over the top.
        drawn = shown
        now = utc_now()
        stands, shown = await state_of(session=session, alert=alert, now=now)
        if shown == drawn:
            break
    return {
        "image_url": attachments.public_url(alert.identifier, kind),
        "bytes": size,
        "standing": drawn,
    }


async def publish_social_image(
    *, session: AsyncSession, job: CapJobEvent, http_client: httpx.AsyncClient
) -> dict[str, Any]:
    """Render a severity-coloured social card (Pillow) and store it."""
    _ = http_client
    alert = await _resolve_alert(session=session, job=job)
    if alert.msg_type not in _PICTURED:
        return {"skipped": True, "reason": "no picture for this message type"}
    infos, areas, own_label = await _picture_source(session=session, alert=alert)
    if not infos:
        # The card is decoration built from the info blocks; with none there is
        # nothing to draw, so skip rather than retry and report a failure.
        return {"skipped": True, "reason": "no info block", "kind": job.kind}
    # The card has room for one headline, so it is that of all the warnings together.
    ended = (
        await withdrawn_by(session, alert)
        if len({info.alert_id for info in infos}) > 1
        else []
    )
    together = joined_headlines(ended)
    names: dict[uuid.UUID, list[str]] = {}
    for area in areas:
        names.setdefault(area.info_id, []).append(area.area_desc)
    parts = [
        Part(
            severity=info.severity.value,
            headline=together or info.headline,
            event=info.event,
            areas=tuple(names.get(info.id, ())),
            expires=info.expires,
            all_clear="AllClear" in (info.response_types or ()),
            expected_from=expected_from(info, alert.sent),
        )
        for info in infos
    ]

    def draw(stands: Standing, now: datetime) -> bytes:
        return render_social_image(
            identifier=alert.identifier,
            message_type=alert.msg_type.value,
            parts=parts,
            standing=stands,
            own_label=own_label,
            now=now,
        )

    return await _draw_and_store(
        session=session, job=job, alert=alert, kind="social", draw=draw
    )


async def publish_static_map(
    *, session: AsyncSession, job: CapJobEvent, http_client: httpx.AsyncClient
) -> dict[str, Any]:
    """Draw the alert's areas over the Grenada map (Pillow, no tile service)."""
    _ = http_client
    alert = await _resolve_alert(session=session, job=job)
    if alert.msg_type not in _PICTURED:
        return {"skipped": True, "reason": "no picture for this message type"}
    infos, areas, own_label = await _picture_source(session=session, alert=alert)
    blocks = map_blocks(infos, areas, sent=alert.sent)

    def draw(stands: Standing, now: datetime) -> bytes | None:
        return render_area_map(
            identifier=alert.identifier,
            sent=alert.sent,
            message_type=alert.msg_type.value,
            blocks=blocks,
            standing=stands,
            own_label=own_label,
            now=now,
        )

    return await _draw_and_store(
        session=session, job=job, alert=alert, kind="map", draw=draw
    )
