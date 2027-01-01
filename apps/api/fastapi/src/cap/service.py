import asyncio
import hashlib
import logging
import uuid
from collections import deque
from collections.abc import Callable, Sequence
from datetime import UTC, datetime, timedelta
from urllib.parse import urlparse

import httpx
import sqlalchemy as sa
from fastapi.concurrency import run_in_threadpool
from lxml import etree
from sqlalchemy import select
from sqlalchemy.exc import DataError, DBAPIError, IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from src.auth.models import User
from src.auth.policy import require_permission
from src.cap.admin_lists import (
    create_predefined_area,
    create_webhook,
    delete_predefined_area,
    get_catalogs,
    get_gms_catalogue,
    get_or_create_settings,
    list_audit_events,
    list_integrations,
    list_predefined_areas,
    read_settings,
    rotate_webhook_secret,
    update_predefined_area,
    update_settings,
    update_webhook,
)
from src.cap.cache import PUBLIC_FEED_KEYS, invalidate, one_warning_keys
from src.cap.common import (
    _as_naive,
    _db_datetime,
    _new_identifier,
    _record_audit,
    feed_grace_expired,
    is_plain_http,
)
from src.cap.event_term_map import with_event_terms
from src.cap.events import publish_alert_step
from src.cap.exceptions import (
    CapAlertChangedError,
    CapAlertNotFoundError,
    CapFeedNotFoundError,
    CapHostRefusedError,
    CapImportError,
    CapNonConformingAlertError,
    CapSigningFailedError,
    CapStateError,
    CapValidationFailedError,
    SelfApprovalRefusedError,
)
from src.cap.feed_links import MAX_FEED_ENTRIES, entry_links
from src.cap.import_coerce import coerce_for_import
from src.cap.leading import has_ended, is_all_clear, part_in_effect
from src.cap.levels import (
    INTERNAL_PARAMETERS,
    PRODUCT_PARAMETER,
    RETIRED_PRODUCT_MESSAGE,
    is_retired_product,
)
from src.cap.mapping import (
    _alert_selectinload_options,
    _area_to_public,
    _as_categories,
    _as_name_values,
    _info_to_public_from_loaded,
    _predefined_area_to_public,
    _to_public,
    _to_public_from_loaded,
)
from src.cap.models import (
    CapAlert,
    CapArea,
    CapAuditEvent,
    CapFeedImport,
    CapIncident,
    CapInfo,
    CapIntegrationStatus,
    CapLifecycleState,
    CapMessageType,
    CapPredefinedArea,
    CapReference,
    CapResource,
    CapSnapshot,
    CapStatus,
)
from src.cap.notifications import (
    notify_review_requested,
    notify_schema_mismatch,
    notify_warning_changed,
)
from src.cap.public_queries import (
    PUBLIC_HAZARD_GROUPS,
    _attach_public_replacements,
    _public_alerts_by_state,
    latest_snapshot_for_identifier,
    public_alert_by_identifier,
    public_all_alerts,
    public_latest_active,
    public_past_alerts,
    public_recent_cancels,
    public_warnings,
    select_public_warnings,
)
from src.cap.safe_fetch import fetch_pinned
from src.cap.schemas import (
    CapAlertAction,
    CapAlertCreate,
    CapAlertPublic,
    CapAlertUpdate,
    CapAreaCreate,
    CapEmergencyPublish,
    CapFeedImportCreate,
    CapFeedImportUpdate,
    CapInfoCreate,
    CapPublishAction,
    CapReferenceCreate,
    CapResourceCreate,
    CapReviewRecord,
    CapSnapshotPublic,
    CapValidationResult,
    CapWithdrawAction,
    cap_name_problem,
)
from src.cap.sign import (
    CapSigningError,
    is_signing_enabled,
    sign_and_verify,
    signing_key_ref,
)
from src.cap.tasks import enqueue_picture_redraws, enqueue_publish_side_effects
from src.cap.transitions import (
    CANCELLATION_STATE,
    EVER_PUBLISHED_STATES,
    OPEN_STATES,
    REVIEWABLE_STATES,
    TRANSITIONS,
    CapAction,
    can_transition,
)
from src.cap.validation import (
    MAX_IMPORT_BYTES,
    ensure_public_host,
    identity_errors,
    name_problems,
    validate_cap_alert,
    validate_feed_url,
    validate_import_url,
)
from src.cap.xml import alert_to_cap_xml, ensure_well_formed, xml_to_alert_data
from src.cap.xsd import first_schema_error, gate_cap_xml
from src.config import settings as app_config
from src.db_io import end_transaction
from src.feature_flags.keys import CAP_OASIS_EVENT_TERMS
from src.feature_flags.service import is_enabled as is_flag_enabled
from src.hazard_library.levels import GmsProduct
from src.utils.datetime import utc_now

logger = logging.getLogger(__name__)

# Generic last_error values for a feed. The UI shows these; the detail is logged.
FEED_ERROR_HOST_REFUSED = "host refused"
FEED_ERROR_FETCH = "could not fetch"
FEED_ERROR_INGEST = "ingest failed"
FEED_ERROR_INSECURE = "plain http no longer allowed"


async def _notify_mismatch_safely(
    *, session: AsyncSession, alert: CapAlert, problem: str, action: str
) -> None:
    """Tell the duty supervisor about a format problem without ever blocking the send.

    The warning or cancellation has already been accepted at this point, so a failed
    notification is logged (identifiers only, no personal data) and swallowed.
    """
    try:
        await notify_schema_mismatch(
            session=session, alert=alert, problem=problem, action=action
        )
    except Exception:
        logger.exception(
            "CAP schema-mismatch notification failed; the alert was still sent",
            extra={"action": action, "identifier": alert.identifier},
        )


async def _report_signing_failure(
    *,
    session: AsyncSession,
    alert: CapAlert,
    actor: User,
    snapshot: CapSnapshot,
    problem: str,
    action: str,
) -> None:
    """An emergency publish or cancellation went out unsigned: audit and tell duty.

    Writes a ``signing_failed`` audit entry on the alert that went out and notifies
    the duty supervisor (``gms.cap_format_problem``). Never blocks the send.
    """
    _record_audit(
        session=session,
        alert_id=alert.id,
        actor=actor,
        action="signing_failed",
        previous_state=None,
        next_state=None,
        note=f"Sent unsigned: XML signing failed ({problem}).",
        payload={
            "snapshot_id": str(snapshot.id),
            "signing_failed": problem,
            "sent_unsigned": True,
        },
    )
    await _notify_mismatch_safely(
        session=session,
        alert=alert,
        problem=f"XML signing failed ({problem}); it was sent unsigned",
        action=f"{action} unsigned",
    )


__all__ = [
    "PUBLIC_HAZARD_GROUPS",
    "_alert_selectinload_options",
    "_area_to_public",
    "_as_categories",
    "_as_naive",
    "_as_name_values",
    "_attach_public_replacements",
    "_db_datetime",
    "_info_to_public_from_loaded",
    "_new_identifier",
    "_predefined_area_to_public",
    "_public_alerts_by_state",
    "_record_audit",
    "_to_public",
    "_to_public_from_loaded",
    "create_predefined_area",
    "create_webhook",
    "delete_predefined_area",
    "get_catalogs",
    "get_gms_catalogue",
    "get_or_create_settings",
    "latest_snapshot_for_identifier",
    "list_audit_events",
    "list_integrations",
    "list_predefined_areas",
    "public_alert_by_identifier",
    "public_all_alerts",
    "public_latest_active",
    "public_past_alerts",
    "public_recent_cancels",
    "public_warnings",
    "read_settings",
    "rotate_webhook_secret",
    "select_public_warnings",
    "update_predefined_area",
    "update_settings",
    "update_webhook",
]


async def list_alerts(
    *,
    session: AsyncSession,
    current_user: User,
    lifecycle_state: CapLifecycleState | None = None,
    review_pending: bool | None = None,
    exclude_cancel: bool = False,
    skip: int = 0,
    limit: int = 100,
) -> tuple[list[CapAlertPublic], int]:
    require_permission(current_user=current_user, permission_key="cap.alert.read")
    base = select(CapAlert)
    if lifecycle_state is not None:
        base = base.where(CapAlert.lifecycle_state == lifecycle_state)
    if review_pending:
        base = base.where(
            CapAlert.self_approved.is_(True), CapAlert.reviewed_at.is_(None)
        )
    if exclude_cancel:
        base = base.where(CapAlert.msg_type != CapMessageType.CANCEL)
    total = await session.scalar(select(sa.func.count()).select_from(base.subquery()))
    stmt = (
        base.order_by(CapAlert.sent.desc())
        .offset(skip)
        .limit(limit)
        .options(*_alert_selectinload_options())
    )
    result = await session.execute(stmt)
    alerts = [_to_public_from_loaded(alert) for alert in result.scalars()]
    return alerts, total or 0


async def get_alert_by_identifier(
    *, session: AsyncSession, current_user: User, identifier: str
) -> CapAlertPublic:
    """One alert by its CAP identifier, with every staff field (the desk's detail page)."""
    require_permission(current_user=current_user, permission_key="cap.alert.read")
    row = (
        (
            await session.execute(
                select(CapAlert)
                .where(CapAlert.identifier == identifier)
                .options(*_alert_selectinload_options())
            )
        )
        .scalars()
        .first()
    )
    if row is None:
        raise CapAlertNotFoundError()
    return await _to_public(session=session, alert=row)


async def get_alert(
    *, session: AsyncSession, current_user: User, alert_id: uuid.UUID
) -> CapAlertPublic:
    # Local, as in submit_alert and approve_alert.
    from src.baseline.models import ApprovalPolicy

    require_permission(current_user=current_user, permission_key="cap.alert.read")
    alert = await get_alert_or_404(session=session, alert_id=alert_id)
    public = await _to_public(session=session, alert=alert)
    # Everyone counted as an author, so the desk hides the buttons the server
    # would refuse (the server still enforces it).
    public.author_user_ids = sorted(
        await _content_authors(session=session, alert=alert), key=str
    )
    policy = await session.get(ApprovalPolicy, "cap")
    public.self_approval_allowed = policy is not None and policy.allow_self_approval
    # The desk shows where a cancelled or updated alert went, so a forecaster
    # can follow the cycle forward. Any status and scope: the desk sees all.
    successors = await session.execute(
        select(CapAlert.identifier, CapAlert.msg_type)
        .join(CapReference, CapReference.alert_id == CapAlert.id)
        .where(
            CapReference.identifier == alert.identifier,
            CapAlert.msg_type.in_({CapMessageType.UPDATE, CapMessageType.CANCEL}),
            CapAlert.lifecycle_state.in_(EVER_PUBLISHED_STATES),
        )
        # Oldest first: a later message may name this one among several, and the
        # desk follows the cycle one step at a time (#913). ``sent`` holds whole
        # seconds, so two messages of one second need the publish time as well.
        .order_by(CapAlert.sent, CapAlert.published_at)
    )
    for identifier, msg_type in successors.all():
        if msg_type == CapMessageType.CANCEL:
            public.cancelled_by_identifier = (
                public.cancelled_by_identifier or identifier
            )
        else:
            public.replaced_by_identifier = public.replaced_by_identifier or identifier
    return public


async def get_alert_xml(
    *, session: AsyncSession, current_user: User, alert_id: uuid.UUID
) -> str:
    """The CAP XML of one alert for a signed-in desk user, whatever its status.

    The public XML feed serves Actual, Public alerts only; the desk also needs
    to read Exercise, Test and System messages. The latest published snapshot
    is returned; an alert never published has none, so the XML is rendered from
    the saved alert (a preview, unsigned). CAP has no per-organisation owner:
    ``cap.alert.read`` is the whole gate, as on ``GET /cap/alerts/{id}``.
    """
    require_permission(current_user=current_user, permission_key="cap.alert.read")
    alert = await get_alert_or_404(session=session, alert_id=alert_id)
    snapshot = (
        (
            await session.execute(
                select(CapSnapshot)
                .where(CapSnapshot.alert_id == alert.id)
                .order_by(CapSnapshot.generated_at.desc())
            )
        )
        .scalars()
        .first()
    )
    if snapshot is not None:
        return snapshot.xml
    public = await _to_public(session=session, alert=alert)
    return alert_to_cap_xml(await _with_flagged_event_terms(session, public))


# The whole fetch of a CAP document (host lookup included), not each read: a server sending a byte at a
# time could otherwise hold an import until the proxy cuts it at 120 s (#3045).
FETCH_DEADLINE_SECONDS = 30.0
#: Client-level timeout for the CAP import and feed clients this module creates (httpx's
#: implicit default was 5 s per phase). ``fetch_pinned`` sets its own per request.
IMPORT_CLIENT_TIMEOUT = httpx.Timeout(connect=5.0, read=5.0, write=5.0, pool=5.0)


async def _fetch_document(
    url: str,
    *,
    http_client: httpx.AsyncClient | None,
    headers: dict[str, str] | None = None,
    allow_http: bool = False,
) -> tuple[int, httpx.Headers, bytes]:
    """GET a CAP document through the SSRF guard, reading at most MAX_IMPORT_BYTES.

    The host is checked on every fetch, whether or not a client was injected, and the
    connection goes to the address that check returned (see ``src.webhooks_out.pinned_fetch``).
    """
    # One deadline covers the host lookup and the whole exchange.
    loop = asyncio.get_running_loop()
    deadline = loop.time() + FETCH_DEADLINE_SECONDS
    try:
        async with asyncio.timeout_at(deadline):
            address = await ensure_public_host(urlparse(url).hostname or "")
    except TimeoutError as exc:
        raise CapImportError(
            "source did not finish within the deadline", temporary=True
        ) from exc
    remaining = deadline - loop.time()
    if remaining <= 0:
        raise CapImportError(
            "source did not finish within the deadline", temporary=True
        )
    owns_client = http_client is None
    client = http_client or httpx.AsyncClient(
        trust_env=False, timeout=IMPORT_CLIENT_TIMEOUT
    )
    try:
        fetched = await fetch_pinned(
            client,
            url,
            address=address,
            max_bytes=MAX_IMPORT_BYTES,
            headers=headers,
            allow_http=allow_http,
            total_timeout=remaining,
        )
        return fetched.status, fetched.headers, fetched.body
    finally:
        if owns_client:
            await client.aclose()


def _prepare_import(raw: bytes) -> tuple[CapAlertCreate, str | None]:
    """The stored content for a document, and the problems to record (None when none).

    Runs in a worker thread: schema validation and coercion are CPU-bound.
    """
    try:
        schema_error = first_schema_error(raw)
        coerced, changes = coerce_for_import(raw)
    except etree.XMLSyntaxError as exc:
        raise CapImportError(f"invalid XML: {exc.msg}") from exc
    payload = xml_to_alert_data(coerced)
    problems = ([schema_error] if schema_error else []) + changes
    return payload, "; ".join(problems)[:1000] or None


async def _read_import(
    *,
    source: str,
    value: str,
    http_client: httpx.AsyncClient | None,
    origin: str,
) -> tuple[CapAlertCreate, str | None]:
    """Fetch or take a document and parse it: the alert, and the problems to record.

    Asks no database, so a feed fetches each entry with no transaction open.
    """
    if source == "url":
        validate_import_url(value)
        _, _, body = await _fetch_document(value, http_client=http_client)
        raw_bytes = body
    else:
        raw_bytes = value.encode("utf-8")
    if len(raw_bytes) > MAX_IMPORT_BYTES:
        raise CapImportError(f"import exceeds {MAX_IMPORT_BYTES} byte limit")
    ensure_well_formed(raw_bytes)
    payload, import_problem = await run_in_threadpool(_prepare_import, raw_bytes)
    if import_problem is not None:
        logger.warning(
            "Imported CAP alert does not fully follow the CAP 1.2 schema",
            extra={
                "identifier": payload.identifier,
                "origin": origin,
                "schema_error": import_problem,
            },
        )
    return payload, import_problem


async def _refuse_stored(*, session: AsyncSession, payload: CapAlertCreate) -> None:
    if payload.identifier:
        existing = await session.execute(
            select(CapAlert).where(CapAlert.identifier == payload.identifier)
        )
        if existing.scalars().first() is not None:
            raise CapImportError(f"alert {payload.identifier} already exists")


async def import_alert(
    *,
    session: AsyncSession,
    current_user: User,
    source: str,
    value: str,
    http_client: httpx.AsyncClient | None = None,
    origin: str = "manual",
) -> CapAlertPublic:
    """Import a CAP alert from a source URL or pasted XML, and store it.

    Only malformed XML and a DTD are refused (400). A document that breaks the CAP
    1.2 schema, or that had to be changed to be stored, is kept with
    ``schema_conformant`` false and every problem listed in ``schema_error``. It is
    never published without the author's confirmation. ``origin`` records whether the
    alert came from a feed or a manual import.
    """
    require_permission(current_user=current_user, permission_key="cap.alert.import")
    if source == "url":
        # Nothing is written yet: no transaction while the source answers (#2842).
        await end_transaction(session)
    payload, import_problem = await _read_import(
        source=source, value=value, http_client=http_client, origin=origin
    )
    await _refuse_stored(session=session, payload=payload)
    return await create_alert(
        session=session,
        current_user=current_user,
        payload=payload,
        schema_error=import_problem,
        import_source=origin,
        permission_key="cap.alert.import",
    )


def _refuse_retired_product(infos: Sequence[CapInfoCreate] | None) -> None:
    if any(
        is_retired_product(parameter)
        for info in infos or ()
        for parameter in info.parameters
    ):
        raise CapValidationFailedError([RETIRED_PRODUCT_MESSAGE])


def _refuse_bad_names(
    msg_type: CapMessageType,
    payload: CapAlertCreate | CapAlertUpdate,
    *,
    sender: str | None,
) -> None:
    """New identifiers and senders follow the CAP character rules (422 otherwise)."""
    problems = name_problems(
        msg_type=msg_type,
        identifier=payload.identifier,
        sender=sender,
        references=payload.references or [],
    )
    if problems:
        raise CapValidationFailedError(problems)


async def _add_draft(
    *,
    session: AsyncSession,
    current_user: User,
    payload: CapAlertCreate,
    schema_error: str | None = None,
    import_source: str | None = None,
    permission_key: str = "cap.alert.create",
) -> CapAlert:
    """Add a draft with its parts and its audit entry, and flush.

    The caller commits it together with what else belongs to the same step (ADR-0090).
    """
    require_permission(current_user=current_user, permission_key=permission_key)
    # Another service's warning is stored as it was sent.
    if import_source is None:
        _refuse_retired_product(payload.info)
    settings = await get_or_create_settings(session=session)
    if import_source is None:
        # The sender of the settings too: a draft that cannot go out is not saved.
        _refuse_bad_names(
            payload.msg_type, payload, sender=payload.sender or settings.sender
        )
    now = utc_now()
    alert = CapAlert(
        identifier=payload.identifier or _new_identifier(settings=settings),
        sender=payload.sender or settings.sender,
        sent=_db_datetime(payload.sent) or now,
        status=payload.status,
        msg_type=payload.msg_type,
        source=payload.source,
        scope=payload.scope,
        restriction=payload.restriction,
        addresses=payload.addresses,
        codes=payload.codes,
        note=payload.note,
        schema_conformant=schema_error is None,
        schema_error=schema_error,
        import_source=import_source,
        created_by_user_id=current_user.id,
        updated_by_user_id=current_user.id,
    )
    session.add(alert)
    await session.flush()
    await _create_children(session=session, alert_id=alert.id, payload=payload)
    _record_audit(
        session=session,
        alert_id=alert.id,
        actor=current_user,
        action="create",
        previous_state=None,
        next_state=alert.lifecycle_state.value,
    )
    await session.flush()
    return alert


async def create_alert(
    *,
    session: AsyncSession,
    current_user: User,
    payload: CapAlertCreate,
    schema_error: str | None = None,
    import_source: str | None = None,
    permission_key: str = "cap.alert.create",
) -> CapAlertPublic:
    """Create a draft. Import and escalation pass their own key (#3424)."""
    alert = await _add_draft(
        session=session,
        current_user=current_user,
        payload=payload,
        schema_error=schema_error,
        import_source=import_source,
        permission_key=permission_key,
    )
    await session.commit()
    await session.refresh(alert)
    return await _to_public(session=session, alert=alert)


async def update_alert(
    *,
    session: AsyncSession,
    current_user: User,
    alert_id: uuid.UUID,
    payload: CapAlertUpdate,
) -> CapAlertPublic:
    require_permission(current_user=current_user, permission_key="cap.alert.edit")
    alert = await get_alert_or_404(session=session, alert_id=alert_id, for_update=True)
    if alert.lifecycle_state not in OPEN_STATES:
        raise CapStateError(
            "Only draft, submitted, or approved CAP alerts can be edited."
        )
    if alert.import_source is None:
        _refuse_retired_product(payload.info)
        _refuse_bad_names(
            payload.msg_type or alert.msg_type, payload, sender=payload.sender
        )

    previous_state = alert.lifecycle_state.value
    update_data = payload.model_dump(exclude_unset=True)
    child_keys = {"references", "incidents", "info"}
    for key, value in update_data.items():
        if key in child_keys:
            continue
        if value is not None:
            setattr(alert, key, _db_datetime(value) if key == "sent" else value)
    # Editing after review invalidates it: approval applies to the content approved.
    if can_transition(alert.lifecycle_state, "revert_to_draft"):
        _set_lifecycle(alert, "revert_to_draft")
        alert.approved_at = None
        alert.self_approved = False
        alert.reviewed_by_user_id = None
        alert.reviewed_at = None
    alert.updated_by_user_id = current_user.id
    alert.updated_at = utc_now()
    session.add(alert)

    if any(key in update_data for key in child_keys):
        await _replace_children(
            session=session,
            alert_id=alert.id,
            references=payload.references,
            incidents=payload.incidents,
            info=payload.info,
        )

    _record_audit(
        session=session,
        alert_id=alert.id,
        actor=current_user,
        action="update",
        previous_state=previous_state,
        next_state=alert.lifecycle_state.value,
    )
    await session.commit()
    await session.refresh(alert)
    logger.info(
        "CAP alert updated",
        extra={"alert_id": str(alert.id), "user_id": str(current_user.id)},
    )
    return await _to_public(session=session, alert=alert)


def _copy_payload(
    public: CapAlertPublic,
    *,
    status: CapStatus,
    msg_type: CapMessageType,
    references: list[CapReferenceCreate],
    note: str | None,
    times_after: datetime | None = None,
) -> CapAlertCreate:
    """A new draft's input copied from ``public`` (timestamps already UTC-aware).

    Internal parameters (the override reason) are left out: a copy is a new
    decision and needs its own. So is a retired product: the forecaster chooses
    one of the current three. With ``times_after``, a time of the first text up to that
    instant is left out too: it belongs to the warning that was copied. The desk edits
    only the first text, so a time left out of another one could never be given again.
    """

    def kept(position: int, time: datetime | None) -> datetime | None:
        if position or time is None or times_after is None:
            return time
        return time if time > times_after else None

    return CapAlertCreate(
        sender=public.sender,
        status=status,
        msg_type=msg_type,
        source=public.source,
        scope=public.scope,
        restriction=public.restriction,
        addresses=public.addresses,
        codes=public.codes,
        note=note,
        references=references,
        # A copy is about another event; only an Update goes on with the same one.
        incidents=public.incidents if msg_type == CapMessageType.UPDATE else [],
        info=[
            CapInfoCreate(
                language=info.language,
                categories=info.categories,
                event=info.event,
                event_codes=info.event_codes,
                response_types=info.response_types,
                urgency=info.urgency,
                severity=info.severity,
                certainty=info.certainty,
                audience=info.audience,
                effective=kept(position, info.effective),
                onset=kept(position, info.onset),
                expires=kept(position, info.expires),
                sender_name=info.sender_name,
                headline=info.headline,
                description=info.description,
                instruction=info.instruction,
                web=info.web,
                contact=info.contact,
                # A copy is a new decision: it needs its own override reason.
                parameters=[
                    item
                    for item in info.parameters
                    if item.value_name not in INTERNAL_PARAMETERS
                    and not is_retired_product(item)
                ],
                resources=[
                    CapResourceCreate(
                        resource_desc=resource.resource_desc,
                        mime_type=resource.mime_type,
                        size=resource.size,
                        uri=resource.uri,
                        deref_uri=resource.deref_uri,
                        digest=resource.digest,
                    )
                    for resource in info.resources
                ],
                areas=[
                    CapAreaCreate(
                        kind=area.kind,
                        area_desc=area.area_desc,
                        predefined_area_id=area.predefined_area_id,
                        polygons=area.polygons,
                        multipolygons=area.multipolygons,
                        circles=area.circles,
                        geocodes=area.geocodes,
                        geometry=area.geometry,
                        altitude=area.altitude,
                        ceiling=area.ceiling,
                    )
                    for area in info.areas
                ],
            )
            for position, info in enumerate(public.info)
        ],
    )


DRILL_STATUSES = frozenset({CapStatus.EXERCISE, CapStatus.TEST})


async def duplicate_alert(
    *, session: AsyncSession, current_user: User, alert_id: uuid.UUID
) -> CapAlertPublic:
    require_permission(current_user=current_user, permission_key="cap.alert.create")
    original = await get_alert_or_404(session=session, alert_id=alert_id)
    if not original.schema_conformant:
        raise CapNonConformingAlertError(
            "This alert was imported and does not fully follow the CAP 1.2 schema, "
            "so it cannot be copied. Author a new alert instead."
        )
    public = await _to_public(session=session, alert=original)
    # Database timestamps are naive UTC; use the public UTC representation when
    # constructing a new input, whose timestamps must carry explicit offsets.
    public = CapAlertPublic.model_validate(public.model_dump(mode="json"))
    return await create_alert(
        session=session,
        current_user=current_user,
        payload=_copy_payload(
            public,
            # A drill stays a drill. A copy of a real warning starts as Draft, so
            # nobody issues one by accident.
            status=public.status
            if public.status in DRILL_STATUSES
            else CapStatus.DRAFT,
            # A copy is a new warning. The desk cannot change the type or the
            # references, so a copied Update or Cancel would withdraw the warning
            # it names, or could never go out when that one has ended.
            msg_type=CapMessageType.ALERT,
            references=[],
            # The note of a Cancel is the reason for that cancellation.
            note=None if public.msg_type == CapMessageType.CANCEL else public.note,
            # Its times are chosen anew; one still to come may be meant, so it stays.
            times_after=datetime.now(UTC),
        ),
    )


UPDATABLE_TYPES = {CapMessageType.ALERT, CapMessageType.UPDATE}


async def _open_update_of(*, session: AsyncSession, identifier: str) -> CapAlert | None:
    """An Update still being prepared (draft, submitted or approved) for ``identifier``."""
    return (
        (
            await session.execute(
                select(CapAlert)
                .join(CapReference, CapReference.alert_id == CapAlert.id)
                .where(
                    CapReference.identifier == identifier,
                    CapAlert.msg_type == CapMessageType.UPDATE,
                    CapAlert.lifecycle_state.in_(OPEN_STATES),
                )
                .order_by(CapAlert.created_at)
            )
        )
        .scalars()
        .first()
    )


async def issue_update(
    *, session: AsyncSession, current_user: User, alert_id: uuid.UUID
) -> tuple[CapAlertPublic, bool]:
    """Start an Update of a published warning: a draft that references it.

    The draft copies the warning's content, keeps its status, sender and scope
    (publishing checks the reference against them) and goes through the usual
    approval. Publishing it supersedes the original. Returns ``(draft, created)``:
    when an Update of this warning is already being prepared, that draft is
    returned instead (``created`` False), so two forecasters do not issue two.
    """
    require_permission(current_user=current_user, permission_key="cap.alert.create")
    # Row lock: two simultaneous requests for the same warning create one draft.
    original = await get_alert_or_404(
        session=session, alert_id=alert_id, for_update=True
    )
    if original.lifecycle_state != CapLifecycleState.PUBLISHED:
        raise CapStateError("Only a published warning can be updated.")
    if original.msg_type not in UPDATABLE_TYPES:
        raise CapStateError("Only an Alert or Update can be updated.")
    if original.import_source:
        raise CapStateError(
            "This alert was imported from another sender. Only its sender can "
            "issue an Update of it."
        )
    if not original.schema_conformant:
        raise CapNonConformingAlertError(
            "This alert does not fully follow the CAP 1.2 schema, so it cannot be "
            "copied into an Update. Author a new alert instead."
        )
    existing = await _open_update_of(session=session, identifier=original.identifier)
    if existing is not None:
        return await _to_public(session=session, alert=existing), False
    public = await _to_public(session=session, alert=original)
    public = CapAlertPublic.model_validate(public.model_dump(mode="json"))
    draft = await _add_draft(
        session=session,
        current_user=current_user,
        payload=_copy_payload(
            public,
            status=public.status,
            msg_type=CapMessageType.UPDATE,
            references=[
                CapReferenceCreate(
                    sender=original.sender,
                    identifier=original.identifier,
                    # From the row, not the JSON copy: that drops microseconds,
                    # and publishing compares the reference with the stored value.
                    sent=original.sent.replace(tzinfo=UTC),
                )
            ],
            note=None,
        ),
    )
    _record_audit(
        session=session,
        alert_id=original.id,
        actor=current_user,
        action="update_started",
        previous_state=original.lifecycle_state.value,
        next_state=original.lifecycle_state.value,
        note=f"Update drafted as {draft.identifier}",
        payload={"update_alert_id": str(draft.id)},
    )
    # The draft and the entry on the original warning, or neither of them.
    await session.commit()
    await session.refresh(draft)
    logger.info(
        "CAP update drafted",
        extra={
            "alert_id": str(original.id),
            "update_alert_id": str(draft.id),
            "user_id": str(current_user.id),
        },
    )
    return await _to_public(session=session, alert=draft), True


async def validate_alert(
    *, session: AsyncSession, current_user: User, alert_id: uuid.UUID
) -> CapValidationResult:
    require_permission(current_user=current_user, permission_key="cap.alert.read")
    row = await get_alert_or_404(session=session, alert_id=alert_id)
    alert = await _to_public(session=session, alert=row)
    result = validate_cap_alert(alert)
    # Only here: publish refuses a retired product before its own validation.
    retired = await _retired_product_errors(session=session, alert=row)
    repeats = await _recent_repeat_warnings(session=session, public=alert)
    gap = await _gap_warnings(session=session, public=alert)
    return CapValidationResult(
        is_valid=result.is_valid and not retired,
        errors=[*result.errors, *retired],
        warnings=[*result.warnings, *repeats, *gap],
    )


async def _gap_warnings(*, session: AsyncSession, public: CapAlertPublic) -> list[str]:
    """Warn when publishing an Update leaves a time without a warning.

    Publishing ends the warning that an Update names at once, also when the Update
    itself starts later. A warning only, never a block. The desk shows it in its own
    words (``check-words.ts``), also before an emergency publish.
    """
    now = _as_naive(utc_now())
    left = [info for info in public.info if not has_ended(info, now)]
    # An All Clear beside a warning is no warning in effect, and not its start.
    parts = [info for info in left if not is_all_clear(info)] or left
    starts = [_as_naive(info.effective) for info in parts if info.effective]
    if (
        public.msg_type != CapMessageType.UPDATE
        or not starts
        or part_in_effect(parts, now)
    ):
        return []
    for reference in public.references:
        replaced = (
            (
                await session.execute(
                    select(CapAlert).where(
                        CapAlert.identifier == reference.identifier,
                        CapAlert.sender == reference.sender,
                        CapAlert.lifecycle_state == CapLifecycleState.PUBLISHED,
                    )
                )
            )
            .scalars()
            .first()
        )
        if replaced is None:
            continue
        old = await _to_public(session=session, alert=replaced)
        current = part_in_effect(old.info, now)
        if current and not is_all_clear(current):
            return [
                "The warning it replaces ends when this Update is published. Until "
                f"{min(starts):%Y-%m-%dT%H:%MZ} neither of them is in effect."
            ]
    return []


REPEAT_WINDOW = timedelta(minutes=60)


def _content_key(public: CapAlertPublic) -> tuple[tuple[str, str, frozenset[str]], ...]:
    return tuple(
        (
            info.event.strip().casefold(),
            (info.headline or "").strip().casefold(),
            frozenset(area.area_desc.strip().casefold() for area in info.areas),
        )
        for info in public.info
    )


async def _recent_repeat_warnings(
    *, session: AsyncSession, public: CapAlertPublic
) -> list[str]:
    """Warn when a new warning repeats one published in the last hour.

    Same event, headline and areas without referencing it usually means the
    author meant an Update, and receivers would show two live warnings for one
    hazard. A warning only, never a block. Idea from wmo-raf/cap-aggregator's
    reissue check (ADR-0056 item 6, #1312).
    """
    if public.msg_type != CapMessageType.ALERT or public.references or not public.info:
        return []
    key = _content_key(public)
    candidates = (
        (
            await session.execute(
                select(CapAlert)
                .where(
                    CapAlert.id != public.id,
                    CapAlert.lifecycle_state == CapLifecycleState.PUBLISHED,
                    CapAlert.msg_type.in_(
                        [CapMessageType.ALERT, CapMessageType.UPDATE]
                    ),
                    CapAlert.sent >= utc_now() - REPEAT_WINDOW,
                )
                .order_by(CapAlert.sent.desc())
                # Bounded even during a storm of publishing; the newest matter most.
                .limit(20)
            )
        )
        .scalars()
        .all()
    )
    for candidate in candidates:
        if _content_key(await _to_public(session=session, alert=candidate)) == key:
            return [
                f"A warning with the same event, headline and areas "
                f"({candidate.identifier}) was published at "
                f"{candidate.sent:%H:%M} UTC. Issue an Update of it instead of a "
                "new warning, unless this is a separate hazard."
            ]
    return []


async def _retired_product_errors(
    *, session: AsyncSession, alert: CapAlert
) -> list[str]:
    """Why an unpublished draft with the retired Advisory product cannot go out.

    Empty for Cancel messages, another service's warnings and anything published.
    """
    if (
        alert.import_source
        or alert.msg_type == CapMessageType.CANCEL
        or not can_transition(alert.lifecycle_state, "emergency_publish")
    ):
        return []
    for info in await _info_rows(session=session, alert_id=alert.id):
        if any(
            item.get("value_name") == PRODUCT_PARAMETER
            and item.get("value") == GmsProduct.ADVISORY.value
            for item in info.parameters or []
        ):
            return [
                "This draft still has the retired product Advisory. Open Edit "
                "draft, choose Outlook, Watch or Warning, and save, or ask a "
                "colleague who can edit."
            ]
    return []


async def _require_current_product(*, session: AsyncSession, alert: CapAlert) -> None:
    """A draft saved with the retired Advisory product is not issued (22 Dec 2026)."""
    if errors := await _retired_product_errors(session=session, alert=alert):
        raise CapValidationFailedError(errors)


async def _require_as_read(
    *, session: AsyncSession, alert: CapAlert, version: str | None
) -> None:
    """Refuse when the saved warning is not the one the person read (#4753).

    Call it right after the row lock and before any other check, so an edit saved in
    between answers "changed" and not "submit it first". Without a version nothing is
    compared: a client that could not read one must still get a warning out.
    """
    if not version:
        return
    saved = await _to_public(session=session, alert=alert, fresh=True)
    if saved.content_version != version:
        raise CapAlertChangedError()


async def submit_alert(
    *,
    session: AsyncSession,
    current_user: User,
    alert_id: uuid.UUID,
    payload: CapAlertAction,
) -> CapAlertPublic:
    require_permission(current_user=current_user, permission_key="cap.alert.submit")
    alert = await get_alert_or_404(session=session, alert_id=alert_id, for_update=True)
    await _require_as_read(
        session=session, alert=alert, version=payload.expected_content_version
    )
    from src.baseline.models import ApprovalPolicy

    policy = await session.get(ApprovalPolicy, "cap")
    if policy is None:
        from src.exceptions import AppException

        raise AppException(
            "Configure the CAP approval policy in HR Setup before submitting", 409
        )
    alert.allow_self_approval = policy.allow_self_approval
    if can_transition(alert.lifecycle_state, "submit"):
        await _require_current_product(session=session, alert=alert)
        public = await _to_public(session=session, alert=alert)
        if errors := identity_errors(public):
            raise CapValidationFailedError(errors)
    return await _transition(
        session=session,
        current_user=current_user,
        alert=alert,
        action="submit",
        note=payload.note,
        timestamp_field="submitted_at",
    )


async def approve_alert(
    *,
    session: AsyncSession,
    current_user: User,
    alert_id: uuid.UUID,
    payload: CapAlertAction,
) -> CapAlertPublic:
    require_permission(current_user=current_user, permission_key="cap.alert.approve")
    alert = await get_alert_or_404(session=session, alert_id=alert_id, for_update=True)
    await _require_as_read(
        session=session, alert=alert, version=payload.expected_content_version
    )
    from src.baseline.models import ApprovalPolicy

    # ADR-0023 amendments (2026-10-23, 2026-12-20): the author may approve their
    # own warning only while the CAP approval policy allows it. Publishing is not
    # delayed; the warning is recorded as self-approved and waits for someone
    # else to mark it reviewed (``record_review``).
    # Everyone who wrote or edited the content counts as an author, not only the
    # creator: otherwise a colleague could edit a warning and approve their own text.
    self_approving = current_user.id in await _content_authors(
        session=session, alert=alert
    )
    if self_approving:
        policy = await session.get(ApprovalPolicy, "cap")
        if policy is None or not policy.allow_self_approval:
            raise SelfApprovalRefusedError()

    def record_self_approval(row: CapAlert) -> None:
        # Runs after the state check, so a refused transition changes nothing.
        row.self_approved = self_approving
        row.reviewed_by_user_id = None
        row.reviewed_at = None

    return await _transition(
        session=session,
        current_user=current_user,
        alert=alert,
        action="approve",
        note=payload.note,
        timestamp_field="approved_at",
        after_state_check=record_self_approval,
    )


async def _content_authors(*, session: AsyncSession, alert: CapAlert) -> set[uuid.UUID]:
    """The creator plus every user who saved an edit of the alert's content.

    Derived from the append-only ``update`` audit events rather than a stored
    list: the audit trail cannot be edited, is written in the same transaction as
    every edit, and needs no migration. It is deliberately the whole history, a
    superset of "since the last return to Draft", so it can only refuse more.
    """
    editors = (
        (
            await session.execute(
                select(CapAuditEvent.actor_user_id).where(
                    CapAuditEvent.alert_id == alert.id,
                    CapAuditEvent.action == "update",
                    CapAuditEvent.actor_user_id.is_not(None),
                )
            )
        )
        .scalars()
        .all()
    )
    # A null actor (a system or deleted user) is dropped: it must never match anyone.
    return {alert.created_by_user_id, *(editor for editor in editors if editor)}


async def _has_approval(*, session: AsyncSession, alert: CapAlert) -> bool:
    """True when an approval is on record (the author may have given it)."""
    actor = (
        await session.execute(
            select(CapAuditEvent.actor_user_id)
            .where(
                CapAuditEvent.alert_id == alert.id, CapAuditEvent.action == "approve"
            )
            .order_by(CapAuditEvent.created_at.desc())
            .limit(1)
        )
    ).scalar_one_or_none()
    return actor is not None


async def record_review(
    *,
    session: AsyncSession,
    current_user: User,
    alert_id: uuid.UUID,
    payload: CapReviewRecord,
) -> CapAlertPublic:
    """Record an optional review by someone other than the author.

    Asking for one is the existing submit step ("Request review" in the
    portal); a review never changes the alert's state or blocks approval.
    """
    require_permission(current_user=current_user, permission_key="cap.alert.review")
    alert = await get_alert_or_404(session=session, alert_id=alert_id, for_update=True)
    if current_user.id in await _content_authors(session=session, alert=alert):
        from src.exceptions import AppException

        raise AppException("A review must come from someone other than the author", 403)
    if payload.outcome == "reviewed" and alert.self_approved and not alert.reviewed_at:
        # The follow-up review of a self-approved warning: who and when.
        alert.reviewed_by_user_id = current_user.id
        alert.reviewed_at = utc_now()
        session.add(alert)
    return await _record_review_event(
        session=session,
        current_user=current_user,
        alert=alert,
        action=payload.outcome,
        note=payload.note,
    )


async def _record_review_event(
    *,
    session: AsyncSession,
    current_user: User,
    alert: CapAlert,
    action: str,
    note: str | None,
) -> CapAlertPublic:
    # A self-approved warning is reviewed after the fact, so it stays reviewable
    # once published, expired or cancelled.
    if alert.lifecycle_state not in REVIEWABLE_STATES and not alert.self_approved:
        raise CapStateError("Only a submitted or approved alert can be reviewed.")
    state = alert.lifecycle_state.value
    _record_audit(
        session=session,
        alert_id=alert.id,
        actor=current_user,
        action=action,
        previous_state=state,
        next_state=state,
        note=note,
    )
    await session.commit()
    await session.refresh(alert)
    logger.info(
        "CAP alert review event",
        extra={
            "alert_id": str(alert.id),
            "action": action,
            "user_id": str(current_user.id),
        },
    )
    return await _to_public(session=session, alert=alert)


async def publish_alert(
    *,
    session: AsyncSession,
    current_user: User,
    alert_id: uuid.UUID,
    payload: CapPublishAction,
) -> tuple[CapAlertPublic, CapSnapshotPublic]:
    """Normal publish: only an Approved alert (the author may have approved it).

    Strict on the schema: a non-conforming document is refused with 422.
    """
    require_permission(current_user=current_user, permission_key="cap.alert.publish")
    alert = await get_alert_or_404(session=session, alert_id=alert_id, for_update=True)
    await _require_as_read(
        session=session, alert=alert, version=payload.expected_content_version
    )
    if not can_transition(alert.lifecycle_state, "publish"):
        raise CapStateError(
            "Only an approved alert can be published. Submit it for approval, "
            "or use emergency publish if you hold that permission."
        )
    if not await _has_approval(session=session, alert=alert):
        raise CapStateError("This alert has no recorded approval.")
    _require_imported_confirmation(alert, payload.confirm_imported)
    await _require_current_product(session=session, alert=alert)
    return await _publish(
        session=session, current_user=current_user, alert=alert, note=payload.note
    )


async def emergency_publish_alert(
    *,
    session: AsyncSession,
    current_user: User,
    alert_id: uuid.UUID,
    payload: CapEmergencyPublish,
) -> tuple[CapAlertPublic, CapSnapshotPublic]:
    """Duty-supervisor publish without approval; reason mandatory, always audited.

    A schema mismatch never blocks it: the warning goes out, and the mismatch is
    audited and sent to the duty supervisor. This is an audited path, not an approval
    bypass: approval rules are unchanged.
    """
    require_permission(
        current_user=current_user, permission_key="cap.alert.publish_emergency"
    )
    reason = payload.reason.strip()
    if not reason:
        raise CapValidationFailedError(["An emergency publish reason is required."])
    alert = await get_alert_or_404(session=session, alert_id=alert_id, for_update=True)
    await _require_as_read(
        session=session, alert=alert, version=payload.expected_content_version
    )
    if not can_transition(alert.lifecycle_state, "emergency_publish"):
        raise CapStateError(
            "Only a draft, submitted or approved alert can be published."
        )
    _require_imported_confirmation(alert, payload.confirm_imported)
    await _require_current_product(session=session, alert=alert)
    return await _publish(
        session=session,
        current_user=current_user,
        alert=alert,
        note=reason,
        emergency_reason=reason,
    )


def _require_imported_confirmation(alert: CapAlert, confirmed: bool) -> None:
    """An imported alert is published only after its author has checked it (409 without)."""
    if alert.import_source and not confirmed:
        raise CapStateError(
            "This alert was imported. Check it against the source, then publish with "
            "confirm_imported set to true."
        )


async def _with_flagged_event_terms(
    session: AsyncSession, public: CapAlertPublic
) -> CapAlertPublic:
    """Add the OASIS event terms when ``cap-oasis-event-terms`` is on; else unchanged."""
    # Never let a flag or mapping problem block a cancel or an emergency publish: a
    # false warning must stay cancellable. The lookup runs in a savepoint so a database
    # error cannot abort the publish transaction. The log holds no alert content.
    try:
        async with session.begin_nested():
            if not await is_flag_enabled(session, CAP_OASIS_EVENT_TERMS):
                return public
        return with_event_terms(public)
    except Exception:
        logger.exception("cap event terms skipped: flag or mapping failed")
        return public


async def _publish(
    *,
    session: AsyncSession,
    current_user: User,
    alert: CapAlert,
    note: str | None,
    emergency_reason: str | None = None,
) -> tuple[CapAlertPublic, CapSnapshotPublic]:
    if alert.msg_type == CapMessageType.CANCEL:
        # Publishing a Cancel message withdraws the alert it references, so it
        # needs the cancel key as well as publish (#3424).
        require_permission(current_user=current_user, permission_key="cap.alert.cancel")
    public = await _to_public(session=session, alert=alert)
    validation = validate_cap_alert(public)
    if not validation.is_valid:
        raise CapValidationFailedError(validation.errors)
    replaced = await _published_references_for_update(
        session=session, alert=alert, public=public
    )
    # Every earlier message of the warning that may still be in force (#913).
    earlier, chain_note = await _earlier_messages(
        session=session, alert=alert, direct=replaced, first_sequence=len(replaced)
    )
    # CAP "sent" is the time the message went out, not when it was drafted. Set it
    # here, on publish, so the XML, the snapshot and the feeds all carry it.
    alert.sent = utc_now().replace(microsecond=0)
    session.add(alert)
    await session.flush()
    if earlier:
        # The first load of the references is held by the session: read them again.
        session.expire(alert, ["cap_references"])
    public = await _to_public(session=session, alert=alert)
    emergency = emergency_reason is not None
    xml, mismatch = await gate_cap_xml(
        alert_to_cap_xml(await _with_flagged_event_terms(session, public)),
        action="emergency_publish" if emergency else "publish",
        identifier=alert.identifier,
        alert_id=alert.id,
        allow_mismatch=emergency,
    )
    snapshot, signing_failure = _snapshot_from_xml(
        alert=alert,
        xml=xml,
        # A Cancel message withdraws a warning, so like a cancellation it is never
        # blocked by a signing failure (ADR-0089).
        allow_unsigned=emergency or alert.msg_type == CapMessageType.CANCEL,
    )
    session.add(snapshot)
    previous_state = alert.lifecycle_state.value
    now = utc_now()
    _set_lifecycle(alert, "emergency_publish" if emergency else "publish")
    alert.published_at = now
    alert.updated_by_user_id = current_user.id
    alert.updated_at = now
    session.add(alert)
    for predecessor in replaced:
        previous = predecessor.lifecycle_state.value
        retire: CapAction = (
            "cancel" if alert.msg_type == CapMessageType.CANCEL else "supersede"
        )
        _set_lifecycle(predecessor, retire)
        predecessor.expired_at = now
        predecessor.updated_by_user_id = current_user.id
        predecessor.updated_at = now
        _record_audit(
            session=session,
            alert_id=predecessor.id,
            actor=current_user,
            action=retire,
            previous_state=previous,
            next_state=predecessor.lifecycle_state.value,
            note=f"Replaced by {alert.identifier}",
        )
    await session.flush()
    await enqueue_publish_side_effects(
        session=session,
        alert_id=alert.id,
        snapshot_id=snapshot.id,
        status=alert.status,
        scope=alert.scope,
        signed=alert.signed,
        signing_failed=alert.signing_failed,
        msg_type=alert.msg_type,
        # Another sender's warning, or an update of one, is not handed to wis2box.
        imported=alert.import_source is not None
        or any(item.import_source is not None for item in replaced),
    )
    if alert.msg_type == CapMessageType.CANCEL:
        # An earlier message shown as replaced now reads cancelled: draw it again.
        for message in (*replaced, *earlier):
            enqueue_picture_redraws(
                session=session, alert=message, standing="cancelled"
            )
    else:
        for predecessor in replaced:
            enqueue_picture_redraws(
                session=session, alert=predecessor, standing="replaced"
            )
    await notify_warning_changed(session=session, alert=alert, actor=current_user)
    await publish_alert_step(session, public)
    audit_payload: dict[str, object] = {"snapshot_id": str(snapshot.id)}
    audit_payload.update(chain_note)
    if emergency:
        audit_payload["emergency"] = True
        audit_payload["reason"] = emergency_reason
    if signing_failure is not None:
        audit_payload["signing_failed"] = signing_failure
        await _report_signing_failure(
            session=session,
            alert=alert,
            actor=current_user,
            snapshot=snapshot,
            problem=signing_failure,
            action="published",
        )
    if mismatch is not None:
        audit_payload["schema_mismatch"] = mismatch
        await _notify_mismatch_safely(
            session=session,
            alert=alert,
            problem=mismatch,
            action="published",
        )
    _record_audit(
        session=session,
        alert_id=alert.id,
        actor=current_user,
        action="emergency_publish" if emergency else "publish",
        previous_state=previous_state,
        next_state=alert.lifecycle_state.value,
        note=note,
        payload=audit_payload,
    )
    await session.commit()
    await session.refresh(alert)
    await session.refresh(snapshot)
    logger.info(
        "CAP alert published",
        extra={
            "alert_id": str(alert.id),
            "identifier": alert.identifier,
            "snapshot_id": str(snapshot.id),
            "user_id": str(current_user.id),
        },
    )
    await invalidate(
        *PUBLIC_FEED_KEYS,
        *one_warning_keys(
            alert.identifier, *(item.identifier for item in (*replaced, *earlier))
        ),
    )
    snapshot_public = CapSnapshotPublic.model_validate(
        snapshot, from_attributes=True
    ).model_copy(
        update={"schema_mismatch": mismatch, "signing_failed": signing_failure}
    )
    return await _to_public(session=session, alert=alert), snapshot_public


async def cancel_alert(
    *,
    session: AsyncSession,
    current_user: User,
    alert_id: uuid.UUID,
    payload: CapWithdrawAction,
) -> CapAlertPublic:
    require_permission(current_user=current_user, permission_key="cap.alert.cancel")
    alert = (
        (
            await session.execute(
                select(CapAlert).where(CapAlert.id == alert_id).with_for_update()
            )
        )
        .scalars()
        .first()
    )
    if alert is None:
        raise CapAlertNotFoundError()
    if not can_transition(alert.lifecycle_state, "cancel"):
        raise CapStateError("Only published CAP alerts can be cancelled.")
    if alert.msg_type not in {CapMessageType.ALERT, CapMessageType.UPDATE}:
        raise CapStateError("Only an Alert or Update can be cancelled.")
    reason = (payload.note or "").strip()
    if not reason:
        raise CapValidationFailedError(["A cancellation reason is required."])
    now = utc_now()
    settings = await get_or_create_settings(session=session)
    cancellation = CapAlert(
        identifier=_new_identifier(settings=settings),
        sender=alert.sender,
        # Whole seconds: CAP 1.2 dates carry none, and the reference to this
        # message must repeat the same instant.
        sent=now.replace(microsecond=0),
        status=alert.status,
        msg_type=CapMessageType.CANCEL,
        source=alert.source,
        scope=alert.scope,
        restriction=alert.restriction,
        addresses=alert.addresses,
        codes=alert.codes,
        note=reason,
        lifecycle_state=CANCELLATION_STATE,
        created_by_user_id=current_user.id,
        updated_by_user_id=current_user.id,
        published_at=now,
    )
    session.add(cancellation)
    await session.flush()
    session.add(
        CapReference(
            alert_id=cancellation.id,
            sequence=0,
            sender=alert.sender,
            identifier=alert.identifier,
            sent=alert.sent,
        )
    )
    earlier, chain_note = await _earlier_messages(
        session=session, alert=cancellation, direct=[alert], first_sequence=1
    )
    await session.flush()
    public_cancel = await _to_public(session=session, alert=cancellation)
    validation = validate_cap_alert(public_cancel)
    if not validation.is_valid:
        raise CapValidationFailedError(validation.errors)
    # A cancellation is never blocked by a schema mismatch: a false warning must be
    # cancellable. A mismatch is audited and sent to the duty supervisor instead.
    cancel_xml, cancel_mismatch = await gate_cap_xml(
        alert_to_cap_xml(await _with_flagged_event_terms(session, public_cancel)),
        action="cancel",
        identifier=cancellation.identifier,
        alert_id=cancellation.id,
        allow_mismatch=True,
    )
    # A cancellation is never blocked by a signing failure either (ADR-0089).
    snapshot, cancel_signing_failure = _snapshot_from_xml(
        alert=cancellation, xml=cancel_xml, allow_unsigned=True
    )
    session.add(snapshot)
    previous_state = alert.lifecycle_state.value
    _set_lifecycle(alert, "cancel")
    alert.expired_at = now
    alert.updated_by_user_id = current_user.id
    alert.updated_at = now
    session.add(alert)
    await session.flush()
    await enqueue_publish_side_effects(
        session=session,
        alert_id=cancellation.id,
        snapshot_id=snapshot.id,
        status=cancellation.status,
        scope=cancellation.scope,
        signed=cancellation.signed,
        signing_failed=cancellation.signing_failed,
        msg_type=cancellation.msg_type,
        imported=alert.import_source is not None
        or cancellation.import_source is not None,
    )
    for message in (alert, *earlier):
        enqueue_picture_redraws(session=session, alert=message, standing="cancelled")
    _record_audit(
        session=session,
        alert_id=alert.id,
        actor=current_user,
        action="cancel",
        previous_state=previous_state,
        next_state=alert.lifecycle_state.value,
        note=reason,
        payload={
            "snapshot_id": str(snapshot.id),
            "cancellation_identifier": cancellation.identifier,
            **chain_note,
            **({"schema_mismatch": cancel_mismatch} if cancel_mismatch else {}),
            **(
                {"signing_failed": cancel_signing_failure}
                if cancel_signing_failure
                else {}
            ),
        },
    )
    if cancel_signing_failure is not None:
        await _report_signing_failure(
            session=session,
            alert=cancellation,
            actor=current_user,
            snapshot=snapshot,
            problem=cancel_signing_failure,
            action="cancelled",
        )
    await notify_warning_changed(
        session=session, alert=cancellation, actor=current_user, about=alert
    )
    await publish_alert_step(
        session, public_cancel, about=await _to_public(session=session, alert=alert)
    )
    if cancel_mismatch is not None:
        await _notify_mismatch_safely(
            session=session,
            alert=cancellation,
            problem=cancel_mismatch,
            action="cancelled",
        )
    await session.commit()
    await session.refresh(alert)
    await invalidate(
        *PUBLIC_FEED_KEYS,
        # An earlier message shown as replaced now reads cancelled.
        *one_warning_keys(
            alert.identifier,
            cancellation.identifier,
            *(item.identifier for item in earlier),
        ),
    )
    return await _to_public(session=session, alert=alert)


# The most earlier messages that one Update or Cancel names. A warning with more is not
# expected, and its row stays locked while the walk runs.
MAX_EARLIER_MESSAGES = 25


async def _earlier_messages(
    *,
    session: AsyncSession,
    alert: CapAlert,
    direct: list[CapAlert],
    first_sequence: int,
) -> tuple[list[CapAlert], dict[str, bool]]:
    """The earlier messages of the same warning that may still be in force (#913).

    CAP 1.2 lets a message name several earlier ones, and the Canadian profile asks an
    Update or Cancel to name every active one, so a receiver that missed the message
    in between still withdraws the first. The chain is read by the server from its own
    records, never from a payload. Each message found is added to ``alert`` as a
    reference after the direct ones, newest first. When the chain cannot be read, the
    message goes out with its direct reference: a Cancel never waits for this. The
    second value is for the audit entry, when the message does not name them all.
    """
    if alert.msg_type not in {CapMessageType.UPDATE, CapMessageType.CANCEL}:
        return [], {}
    try:
        async with session.begin_nested():
            found, cut = await _walk_earlier(
                session=session, alert=alert, direct=direct
            )
            for offset, message in enumerate(found):
                session.add(
                    CapReference(
                        alert_id=alert.id,
                        sequence=first_sequence + offset,
                        sender=message.sender,
                        identifier=message.identifier,
                        sent=message.sent,
                    )
                )
            await session.flush()
    except Exception:
        logger.exception(
            "cap reference chain skipped: it could not be read",
            extra={"identifier": alert.identifier},
        )
        return [], {"earlier_messages_not_named": True}
    return found, {"earlier_messages_cut": True} if cut else {}


async def _walk_earlier(
    *, session: AsyncSession, alert: CapAlert, direct: list[CapAlert]
) -> tuple[list[CapAlert], bool]:
    """Follow every message back to what it replaced, as our own records say it.

    A stored reference alone proves nothing: an Alert can carry references that nobody
    checked. So only an Update is followed, and only to a message that publishing this
    Update ended: ``_publish`` writes one instant into both rows. Returns the messages
    and whether the limit left some out; it looks at no more than the limit and one.
    """
    now = utc_now()
    still_open = (
        select(CapInfo.id)
        .where(
            CapInfo.alert_id == CapAlert.id,
            sa.or_(CapInfo.expires.is_(None), CapInfo.expires > now),
        )
        .exists()
    )
    seen = {item.id for item in direct}
    waiting = deque(direct)
    found: list[CapAlert] = []
    room = MAX_EARLIER_MESSAGES
    cut = False
    while waiting and not cut:
        current = waiting.popleft()
        if not _replaced_others(current):
            continue
        replaced = await session.execute(
            select(CapAlert, still_open)
            .join(CapReference, CapReference.identifier == CapAlert.identifier)
            .where(
                CapReference.alert_id == current.id,
                CapAlert.expired_at == current.published_at,
                CapAlert.published_at.is_not(None),
                CapAlert.msg_type.in_({CapMessageType.ALERT, CapMessageType.UPDATE}),
                CapAlert.sender == alert.sender,
                CapAlert.status == alert.status,
                CapAlert.scope == alert.scope,
                CapAlert.import_source.is_(None),
                CapAlert.id.not_in(list(seen)),
            )
            .order_by(CapReference.sequence)
            .limit(room + 1)
        )
        for message, is_open in replaced.all():
            if message.id in seen:
                continue
            if room == 0:
                logger.warning(
                    "cap reference chain cut: more earlier messages than the limit",
                    extra={
                        "identifier": alert.identifier,
                        "limit": MAX_EARLIER_MESSAGES,
                    },
                )
                cut = True
                break
            room -= 1
            seen.add(message.id)
            waiting.append(message)
            # An identifier from before the CAP character rule would spoil the list.
            if is_open and not cap_name_problem(message.identifier, "identifier"):
                found.append(message)
    newest_first = sorted(
        found, key=lambda message: message.published_at or now, reverse=True
    )
    return newest_first, cut


def _replaced_others(message: CapAlert) -> bool:
    """An own, published Update: the only message whose references we checked."""
    return (
        message.msg_type == CapMessageType.UPDATE
        and message.published_at is not None
        and message.import_source is None
    )


async def _published_references_for_update(
    *, session: AsyncSession, alert: CapAlert, public: CapAlertPublic
) -> list[CapAlert]:
    if alert.msg_type not in {CapMessageType.UPDATE, CapMessageType.CANCEL}:
        return []
    if alert.msg_type == CapMessageType.CANCEL and not (public.note or "").strip():
        raise CapValidationFailedError(["A cancellation reason is required."])
    if not public.references:
        raise CapValidationFailedError(["Update and Cancel require a reference."])
    predecessors: list[CapAlert] = []
    identifiers: set[str] = set()
    for reference in public.references:
        if (
            reference.identifier == alert.identifier
            or reference.identifier in identifiers
        ):
            raise CapValidationFailedError(
                ["References must be distinct earlier messages."]
            )
        identifiers.add(reference.identifier)
        target = (
            (
                await session.execute(
                    select(CapAlert)
                    .where(CapAlert.identifier == reference.identifier)
                    .with_for_update()
                )
            )
            .scalars()
            .first()
        )
        if (
            target is None
            or target.sender != reference.sender
            or target.sent != _as_naive(reference.sent)
            or target.sender != alert.sender
            or target.scope != alert.scope
            or target.status != alert.status
            or target.msg_type not in {CapMessageType.ALERT, CapMessageType.UPDATE}
            or target.lifecycle_state != CapLifecycleState.PUBLISHED
        ):
            raise CapValidationFailedError(
                [
                    f"Reference {reference.identifier} is not a current message from this sender."
                ]
            )
        predecessors.append(target)
    return predecessors


async def expire_alert(
    *,
    session: AsyncSession,
    current_user: User,
    alert_id: uuid.UUID,
    payload: CapWithdrawAction,
) -> CapAlertPublic:
    require_permission(current_user=current_user, permission_key="cap.alert.expire")
    alert = await get_alert_or_404(session=session, alert_id=alert_id, for_update=True)
    identifier = alert.identifier
    public = await _transition(
        session=session,
        current_user=current_user,
        alert=alert,
        action="expire",
        note=payload.note,
        timestamp_field="expired_at",
        # Queued in the same transaction as the state change.
        after_state_check=lambda ended: enqueue_picture_redraws(
            session=session, alert=ended, standing="ended"
        ),
    )
    # Expiring removes the alert from the active feeds; invalidate the public
    # caches so latest-active/past reflect it immediately (matches publish/cancel).
    await invalidate(*PUBLIC_FEED_KEYS, *one_warning_keys(identifier))
    return public


async def get_alert_or_404(
    *, session: AsyncSession, alert_id: uuid.UUID, for_update: bool = False
) -> CapAlert:
    """Load an alert. ``for_update`` takes a row lock until the transaction ends.

    Lifecycle writers (edit, submit, approve, publish, expire) lock so an edit
    and a publish cannot interleave; the loser re-reads the committed state.
    """
    stmt = select(CapAlert).where(CapAlert.id == alert_id)
    if for_update:
        stmt = stmt.with_for_update().execution_options(populate_existing=True)
    result = await session.execute(stmt)
    alert = result.scalars().first()
    if not alert:
        raise CapAlertNotFoundError()
    return alert


def _state_refusal(action: CapAction) -> str:
    """The refusal for an action from a state the table does not allow."""
    allowed_text = ", ".join(
        state.value
        for state in sorted(
            TRANSITIONS[action].allowed_from, key=lambda item: item.value
        )
    )
    return f"CAP alert must be in one of these states: {allowed_text}."


def _set_lifecycle(alert: CapAlert, action: CapAction) -> None:
    """The only assignment to ``CapAlert.lifecycle_state`` in this module.

    Checks the table in ``transitions.py`` first, so an action from a state it
    does not allow is refused with the generic 409 instead of written.
    """
    if not can_transition(alert.lifecycle_state, action):
        raise CapStateError(_state_refusal(action))
    alert.lifecycle_state = TRANSITIONS[action].target


async def _transition(
    *,
    session: AsyncSession,
    current_user: User,
    alert: CapAlert,
    action: CapAction,
    note: str | None,
    timestamp_field: str,
    after_state_check: Callable[[CapAlert], None] | None = None,
) -> CapAlertPublic:
    previous_state = alert.lifecycle_state.value
    _set_lifecycle(alert, action)
    if after_state_check is not None:
        after_state_check(alert)
    next_state = alert.lifecycle_state
    setattr(alert, timestamp_field, utc_now())
    alert.updated_by_user_id = current_user.id
    alert.updated_at = utc_now()
    session.add(alert)
    _record_audit(
        session=session,
        alert_id=alert.id,
        actor=current_user,
        action=action,
        previous_state=previous_state,
        next_state=next_state.value,
        note=note,
    )
    if action == "submit" and alert.status == CapStatus.ACTUAL:
        await notify_review_requested(
            session=session,
            alert=alert,
            actor=current_user,
            ineligible_authors=()
            if alert.allow_self_approval
            else await _content_authors(session=session, alert=alert),
        )
    await session.commit()
    await session.refresh(alert)
    logger.info(
        "CAP alert state transition",
        extra={
            "alert_id": str(alert.id),
            "action": action,
            "previous_state": previous_state,
            "next_state": next_state.value,
            "user_id": str(current_user.id),
        },
    )
    return await _to_public(session=session, alert=alert)


async def _create_children(
    *, session: AsyncSession, alert_id: uuid.UUID, payload: CapAlertCreate
) -> None:
    for index, reference in enumerate(payload.references):
        session.add(
            _reference_from_payload(
                alert_id=alert_id, sequence=index, payload=reference
            )
        )
    for index, incident in enumerate(payload.incidents):
        session.add(CapIncident(alert_id=alert_id, sequence=index, value=incident))
    for index, info_payload in enumerate(payload.info):
        await _create_info(
            session=session, alert_id=alert_id, sequence=index, payload=info_payload
        )


async def _replace_children(
    *,
    session: AsyncSession,
    alert_id: uuid.UUID,
    references: list[CapReferenceCreate] | None,
    incidents: list[str] | None,
    info: list[CapInfoCreate] | None,
) -> None:
    if references is not None:
        await session.execute(
            sa.delete(CapReference).where(CapReference.alert_id == alert_id)
        )
        for index, reference in enumerate(references):
            session.add(
                _reference_from_payload(
                    alert_id=alert_id, sequence=index, payload=reference
                )
            )
    if incidents is not None:
        await session.execute(
            sa.delete(CapIncident).where(CapIncident.alert_id == alert_id)
        )
        for index, incident in enumerate(incidents):
            session.add(CapIncident(alert_id=alert_id, sequence=index, value=incident))
    if info is not None:
        info_rows = await _info_rows(session=session, alert_id=alert_id)
        info_ids = [row.id for row in info_rows]
        if info_ids:
            await session.execute(
                sa.delete(CapArea).where(CapArea.info_id.in_(info_ids))
            )
            await session.execute(
                sa.delete(CapResource).where(CapResource.info_id.in_(info_ids))
            )
        await session.execute(sa.delete(CapInfo).where(CapInfo.alert_id == alert_id))
        for index, info_payload in enumerate(info):
            await _create_info(
                session=session, alert_id=alert_id, sequence=index, payload=info_payload
            )


async def _create_info(
    *, session: AsyncSession, alert_id: uuid.UUID, sequence: int, payload: CapInfoCreate
) -> None:
    info = CapInfo(
        alert_id=alert_id,
        sequence=sequence,
        language=payload.language,
        categories=[category.value for category in payload.categories],
        event=payload.event,
        event_codes=[item.model_dump() for item in payload.event_codes],
        response_types=payload.response_types,
        urgency=payload.urgency,
        severity=payload.severity,
        certainty=payload.certainty,
        audience=payload.audience,
        effective=_db_datetime(payload.effective),
        onset=_db_datetime(payload.onset),
        expires=_db_datetime(payload.expires),
        sender_name=payload.sender_name,
        headline=payload.headline,
        description=payload.description,
        instruction=payload.instruction,
        web=payload.web,
        contact=payload.contact,
        parameters=[item.model_dump() for item in payload.parameters],
    )
    session.add(info)
    await session.flush()
    for index, resource in enumerate(payload.resources):
        session.add(
            _resource_from_payload(info_id=info.id, sequence=index, payload=resource)
        )
    for index, area in enumerate(payload.areas):
        if (
            area.predefined_area_id is not None
            and await session.get(CapPredefinedArea, area.predefined_area_id) is None
        ):
            raise CapValidationFailedError(
                [f"Area {index + 1} refers to an unknown predefined area"]
            )
        session.add(_area_from_payload(info_id=info.id, sequence=index, payload=area))


def _reference_from_payload(
    *, alert_id: uuid.UUID, sequence: int, payload: CapReferenceCreate
) -> CapReference:
    return CapReference(
        alert_id=alert_id,
        sequence=sequence,
        sender=payload.sender,
        identifier=payload.identifier,
        sent=_db_datetime(payload.sent) or utc_now(),
    )


def _resource_from_payload(
    *, info_id: uuid.UUID, sequence: int, payload: CapResourceCreate
) -> CapResource:
    return CapResource(
        info_id=info_id,
        sequence=sequence,
        resource_desc=payload.resource_desc,
        mime_type=payload.mime_type,
        size=payload.size,
        uri=payload.uri,
        deref_uri=payload.deref_uri,
        digest=payload.digest,
    )


def _area_from_payload(
    *, info_id: uuid.UUID, sequence: int, payload: CapAreaCreate
) -> CapArea:
    return CapArea(
        info_id=info_id,
        predefined_area_id=payload.predefined_area_id,
        sequence=sequence,
        kind=payload.kind,
        area_desc=payload.area_desc,
        polygons=payload.polygons,
        multipolygons=payload.multipolygons,
        circles=payload.circles,
        geocodes=[item.model_dump() for item in payload.geocodes],
        geometry=payload.geometry,
        altitude=payload.altitude,
        ceiling=payload.ceiling,
    )


async def _info_rows(*, session: AsyncSession, alert_id: uuid.UUID) -> list[CapInfo]:
    result = await session.execute(
        select(CapInfo).where(CapInfo.alert_id == alert_id).order_by(CapInfo.sequence)
    )
    return list(result.scalars())


def _snapshot_from_xml(
    *, alert: CapAlert, xml: str, allow_unsigned: bool
) -> tuple[CapSnapshot, str | None]:
    """Sign, verify and snapshot the XML; return the snapshot and any signing failure.

    Signing is a no-op unless configured. When it is configured, the signature is
    verified right after signing and the certificate must be within its dates
    (ADR-0089). A failure stops a normal publish (``CapSigningFailedError``, 503);
    emergency publish, cancellation and a published Cancel message
    (``allow_unsigned``) go out unsigned and
    the caller audits and reports the returned problem. The outcome is set on the
    alert (``signed``, ``signing_failed``), never marked inside the XML.
    """
    failure: str | None = None
    try:
        stored_xml = sign_and_verify(xml)
    except CapSigningError as exc:
        failure = str(exc)
        logger.error(
            "CAP XML signing failed",
            extra={
                "identifier": alert.identifier,
                "problem": failure,
                "sent_unsigned": allow_unsigned,
            },
        )
        if not allow_unsigned:
            raise CapSigningFailedError(failure) from None
        stored_xml = xml
    signed = is_signing_enabled() and failure is None
    alert.signed = signed
    alert.signing_failed = failure is not None
    snapshot = CapSnapshot(
        alert_id=alert.id,
        identifier=alert.identifier,
        xml=stored_xml,
        content_hash=hashlib.sha256(stored_xml.encode("utf-8")).hexdigest(),
        generated_at=utc_now(),
        signed_at=utc_now() if signed else None,
        signing_key_ref=signing_key_ref() if signed else None,
    )
    return snapshot, failure


# --------------------------------------------------------------------------- #
# External CAP feed ingestion
# --------------------------------------------------------------------------- #


async def list_feeds(
    *, session: AsyncSession, current_user: User
) -> list[CapFeedImport]:
    require_permission(current_user=current_user, permission_key="cap.feed.read")
    result = await session.execute(
        select(CapFeedImport).order_by(CapFeedImport.created_at.desc()).limit(100)
    )
    return list(result.scalars().all())


async def create_feed(
    *, session: AsyncSession, current_user: User, payload: CapFeedImportCreate
) -> CapFeedImport:
    require_permission(current_user=current_user, permission_key="cap.feed.manage")
    validate_feed_url(payload.url)
    feed = CapFeedImport(name=payload.name, url=payload.url)
    session.add(feed)
    await session.commit()
    await session.refresh(feed)
    return feed


async def update_feed(
    *,
    session: AsyncSession,
    current_user: User,
    feed_id: uuid.UUID,
    payload: CapFeedImportUpdate,
) -> CapFeedImport:
    require_permission(current_user=current_user, permission_key="cap.feed.manage")
    feed = await session.get(CapFeedImport, feed_id)
    if feed is None:
        raise CapFeedNotFoundError()
    # A changed URL must be https on port 443. Re-sending the stored URL is not a
    # change, so a legacy http feed can still be renamed or paused during its grace.
    url_changed = payload.url is not None and payload.url != feed.url
    if url_changed and payload.url is not None:
        validate_feed_url(payload.url)
    for field, value in payload.model_dump(exclude_unset=True).items():
        setattr(feed, field, value)
    if url_changed:
        # The new URL passed the https check: the old flag no longer applies.
        feed.insecure_since = None
        feed.last_etag = None
        if feed.last_error == FEED_ERROR_INSECURE:
            feed.last_error = None
    feed.updated_at = utc_now()
    session.add(feed)
    await session.commit()
    await session.refresh(feed)
    return feed


async def delete_feed(
    *, session: AsyncSession, current_user: User, feed_id: uuid.UUID
) -> None:
    require_permission(current_user=current_user, permission_key="cap.feed.delete")
    feed = await session.get(CapFeedImport, feed_id)
    if feed is None:
        raise CapFeedNotFoundError()
    await session.delete(feed)
    await session.commit()


async def _system_user(*, session: AsyncSession) -> User | None:
    """The actor for automated ingestion (first superuser; bypasses permissions)."""
    result = await session.execute(
        select(User)
        .where(User.email == app_config.FIRST_SUPERUSER.lower())
        .options(selectinload(User.roles))
    )
    return result.scalars().first()


async def flag_insecure_feed(
    *, session: AsyncSession, feed: CapFeedImport, now: datetime
) -> bool:
    """Start the 14-day grace of a plain-http feed, once. Returns whether this call set it.

    The write is a compare-and-set on what the worker read: it only touches a row that is
    still unflagged and still has exactly the URL the worker judged to be plain http. A
    staff change to https between the read and this write therefore cannot leave a flag
    on an https feed. The feed is reloaded afterwards so the caller sees the stored URL
    and flag.
    """
    if not is_plain_http(feed.url):
        return False
    result = await session.execute(
        sa.update(CapFeedImport)
        .where(
            CapFeedImport.id == feed.id,
            CapFeedImport.insecure_since.is_(None),
            CapFeedImport.url == feed.url,
        )
        .values(insecure_since=now)
        .returning(CapFeedImport.id)
    )
    flagged = result.scalar_one_or_none() is not None
    await session.commit()
    await session.refresh(feed)
    if flagged:
        logger.warning(
            "CAP feed flagged: plain http, grace period started",
            extra={"feed_id": str(feed.id)},
        )
    return flagged


async def _import_entry(
    *,
    session: AsyncSession,
    system_user: User,
    payload: CapAlertCreate,
    import_problem: str | None,
) -> None:
    """Add one entry of a feed, unless it is stored already. Flushes only."""
    await _refuse_stored(session=session, payload=payload)
    await _add_draft(
        session=session,
        current_user=system_user,
        payload=payload,
        schema_error=import_problem,
        import_source="feed",
        permission_key="cap.alert.import",
    )


def _entry_is_at_fault(exc: Exception) -> bool:
    """True when the content of an entry failed: a value that Python or the database
    refuses, so the next look would end the same way. Anything else (no connection, a
    full pool, a lock, a timeout, a fault of ours) says nothing about the entry."""
    if isinstance(exc, (ValueError, IntegrityError, DataError)):
        return True
    # The driver itself refuses some values, such as a number too large for its column.
    return (
        isinstance(exc, DBAPIError)
        and exc.orig is not None
        and isinstance(exc.orig.__cause__, ValueError)
    )


async def import_feed(
    *,
    session: AsyncSession,
    feed: CapFeedImport,
    system_user: User,
    http_client: httpx.AsyncClient | None,
) -> dict[str, int]:
    """Fetch a feed, then import each entry (dedupe by identifier).

    The feed and every entry go through the same SSRF guard and size cap. Each entry is
    saved on its own. A bad one is undone and skipped and the loop carries on, so one
    poison entry cannot stop the feed. The feed's progress is saved at the end, and its
    new etag only when no entry was missed for a reason that may pass.
    """
    now = utc_now()
    if is_plain_http(feed.url) and feed.insecure_since is None:
        await flag_insecure_feed(session=session, feed=feed, now=now)
    plain_http = is_plain_http(feed.url)
    if not plain_http and feed.insecure_since is not None:
        # The feed moved to https (the flag is stale): the grace no longer applies.
        feed.insecure_since = None
        session.add(feed)
        await session.commit()
    if plain_http and feed_grace_expired(feed.insecure_since, now):
        logger.warning(
            "CAP feed skipped: plain http and the grace period has ended",
            extra={"feed_id": str(feed.id)},
        )
        if feed.last_error != FEED_ERROR_INSECURE:
            feed.last_error = FEED_ERROR_INSECURE
            session.add(feed)
            await session.commit()
        return {"created": 0, "skipped": 0}
    # The importing account's right is checked once, before anything is fetched: without
    # it the feed fails as a whole (marked, the next feed is still read) and is never
    # counted as read with every entry skipped.
    require_permission(current_user=system_user, permission_key="cap.alert.import")
    try:
        validate_import_url(feed.url)
        headers = {"If-None-Match": feed.last_etag} if feed.last_etag else None
        await end_transaction(session)
        status, response_headers, body = await _fetch_document(
            feed.url,
            http_client=http_client,
            headers=headers,
            allow_http=plain_http,
        )
    except CapImportError as exc:
        # The detail names the host and the resolver; keep it in the log only.
        logger.warning(
            "CAP feed refused or unreachable",
            extra={"feed_id": str(feed.id), "detail": str(exc)},
        )
        feed.last_checked_at = now
        feed.last_error = (
            FEED_ERROR_HOST_REFUSED
            if isinstance(exc, CapHostRefusedError)
            else FEED_ERROR_FETCH
        )
        session.add(feed)
        await session.commit()
        return {"created": 0, "skipped": 0}
    if status == 304:
        feed.last_checked_at = now
        session.add(feed)
        await session.commit()
        return {"created": 0, "skipped": 0}

    links = await run_in_threadpool(entry_links, body, feed.url)
    if len(links) > MAX_FEED_ENTRIES:
        logger.warning(
            "CAP feed has more entries than one poll reads",
            extra={"feed_id": str(feed.id), "skipped": len(links) - MAX_FEED_ENTRIES},
        )
        links = links[:MAX_FEED_ENTRIES]
    created = 0
    skipped = 0
    unread = False
    for link in links:
        try:
            payload, import_problem = await _read_import(
                source="url", value=link, http_client=http_client, origin="feed"
            )
            async with session.begin_nested():
                await _import_entry(
                    session=session,
                    system_user=system_user,
                    payload=payload,
                    import_problem=import_problem,
                )
        except CapImportError as exc:
            # Malformed, a DTD or a duplicate: skip, keep going. When its source did not
            # answer just now, this look must not count as complete.
            skipped += 1
            unread = unread or exc.temporary
        except Exception as exc:  # refused by the database, for example: the same
            skipped += 1
            unread = unread or not _entry_is_at_fault(exc)
            logger.warning(
                "CAP feed entry could not be stored",
                extra={"feed_id": str(feed.id), "error_type": type(exc).__name__},
            )
        else:
            created += 1
        # commit: each entry is a unit of its own, and a later one must not undo it
        await session.commit()

    feed.last_checked_at = utc_now()
    feed.last_error = None
    if not unread:
        # The old one stays when an entry was missed for a reason that may pass: the next
        # look then reads the feed again (what is stored counts as a duplicate), not a 304.
        feed.last_etag = response_headers.get("etag") or feed.last_etag
    session.add(feed)
    await session.commit()
    return {"created": created, "skipped": skipped}


async def ingest_all_active_feeds(
    *, session: AsyncSession, http_client: httpx.AsyncClient | None = None
) -> int:
    """Worker entrypoint: ingest every ACTIVE feed. Returns count processed.

    A feed that fails is undone and marked, and the feeds behind it are still read.
    """
    if await _system_user(session=session) is None:
        logger.warning("CAP feed ingestion skipped: no superuser seeded")
        return 0
    feed_ids = list(
        await session.scalars(
            select(CapFeedImport.id).where(
                CapFeedImport.status == CapIntegrationStatus.ACTIVE
            )
        )
    )
    owns_client = http_client is None
    client = http_client or httpx.AsyncClient(
        trust_env=False, timeout=IMPORT_CLIENT_TIMEOUT
    )
    try:
        for feed_id in feed_ids:
            try:
                # Read for each feed: a rollback expires what was read before it, and
                # somebody may have deleted the feed, switched it off or given it
                # another address while the ones before it were read.
                feed = await session.get(CapFeedImport, feed_id, populate_existing=True)
                system_user = await _system_user(session=session)
                if (
                    feed is None
                    or feed.status != CapIntegrationStatus.ACTIVE
                    or system_user is None
                ):
                    continue
                await import_feed(
                    session=session,
                    feed=feed,
                    system_user=system_user,
                    http_client=client,
                )
            except Exception as exc:
                # Undone first: a commit would keep what is half done, and after a
                # database error it would fail and stop the feeds behind this one.
                await session.rollback()
                await session.execute(
                    sa.update(CapFeedImport)
                    .where(CapFeedImport.id == feed_id)
                    .values(last_error=FEED_ERROR_INGEST, last_checked_at=utc_now())
                )
                # commit: each feed is a unit of its own, and its failure is kept
                await session.commit()
                logger.warning(
                    "CAP feed ingest failed",
                    extra={"feed_id": str(feed_id), "detail": repr(exc)},
                )
    finally:
        if owns_client:
            await client.aclose()
    return len(feed_ids)
