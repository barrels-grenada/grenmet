"""Settings, catalogues, predefined areas, audit events and integrations."""

import secrets
import uuid
from datetime import timedelta
from typing import Any
from urllib.parse import urlsplit

import sqlalchemy as sa
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from src.auth.policy import require_any_permission, require_permission
from src.cap import catalogue, webhook_secrets
from src.cap.common import _record_audit
from src.cap.exceptions import (
    CapOfficesChangedError,
    CapPredefinedAreaInUseError,
    CapPredefinedAreaNameTakenError,
    CapPredefinedAreaNotFoundError,
    CapWebhookNotFoundError,
)
from src.cap.mapping import _predefined_area_to_public
from src.cap.models import (
    CapAlert,
    CapArea,
    CapAuditEvent,
    CapCertainty,
    CapInfo,
    CapIntegrationStatus,
    CapJobEvent,
    CapLifecycleState,
    CapMessageType,
    CapMqttBroker,
    CapPredefinedArea,
    CapResponseType,
    CapScope,
    CapSettings,
    CapStatus,
    CapUrgency,
    CapWebhook,
)
from src.cap.schemas import (
    CapAuditEventPublic,
    CapCatalogsPublic,
    CapCategoryLabelPublic,
    CapColourRulePublic,
    CapHazardGroupPublic,
    CapParishPublic,
    CapPredefinedAreaCreate,
    CapPredefinedAreaPublic,
    CapPredefinedAreaUpdate,
    CapProductRulePublic,
    CapSettingsPublic,
    CapSettingsUpdate,
    CapWebhookCreate,
    CapWebhookCreated,
    CapWebhookPublic,
    CapWebhookRotate,
    CapWebhookRotated,
    CapWebhookUpdate,
    GmsCataloguePublic,
)
from src.cap.tasks import not_configured_channels
from src.cap.validation import validate_webhook_url
from src.hazard_library.cap_codes import CapCategory, CapSeverity
from src.utils import secret_box
from src.utils.datetime import utc_now


async def get_or_create_settings(*, session: AsyncSession) -> CapSettings:
    result = await session.execute(select(CapSettings).order_by(CapSettings.created_at))
    settings = result.scalars().first()
    if settings:
        return settings
    settings = CapSettings()
    session.add(settings)
    await session.flush()
    return settings


async def read_settings(
    *, session: AsyncSession, current_user: User
) -> CapSettingsPublic:
    require_permission(current_user=current_user, permission_key="cap.settings.read")
    settings = await get_or_create_settings(session=session)
    await session.commit()
    await session.refresh(settings)
    return CapSettingsPublic.model_validate(settings, from_attributes=True)


# Settings fields whose values are masked in the audit trail. The value is a reference
# to the signing material, and the audit trail is read by every CAP desk user.
SENSITIVE_SETTINGS_FIELDS = frozenset({"signing_certificate_ref"})


def _settings_change(*, field: str, old: object, new: object) -> dict[str, Any]:
    """One audit change, shaped like ``src.audit.listener`` rows (field, old, new, sensitive).

    A sensitive field keeps its name and a ``masked`` flag, but not its values.
    """
    if field in SENSITIVE_SETTINGS_FIELDS:
        return {"field": field, "sensitive": True, "masked": True}
    return {"field": field, "old": old, "new": new, "sensitive": False}


async def update_settings(
    *, session: AsyncSession, current_user: User, payload: CapSettingsUpdate
) -> CapSettingsPublic:
    require_permission(current_user=current_user, permission_key="cap.settings.manage")
    settings = await get_or_create_settings(session=session)
    values = payload.model_dump(exclude_unset=True)
    before = values.pop("offices_to_tell_before", None)
    if "offices_to_tell" in values:
        # Row lock: two saves from the same list run one after the other, so the
        # second sees the first and is refused. The list that is already stored is
        # not a conflict: the answer to the first save can have been lost.
        await session.refresh(settings, with_for_update=True)
        if settings.offices_to_tell not in (before, values["offices_to_tell"]):
            raise CapOfficesChangedError()
    changes: list[dict[str, Any]] = []
    for key, value in values.items():
        old = getattr(settings, key)
        if old == value:
            continue
        changes.append(_settings_change(field=key, old=old, new=value))
        setattr(settings, key, value)
    settings.updated_at = utc_now()
    session.add(settings)
    _record_audit(
        session=session,
        alert_id=None,
        actor=current_user,
        action="settings.update",
        previous_state=None,
        next_state=None,
        payload={"changes": changes},
    )
    await session.commit()
    await session.refresh(settings)
    return CapSettingsPublic.model_validate(settings, from_attributes=True)


def get_catalogs(*, current_user: User) -> CapCatalogsPublic:
    require_permission(current_user=current_user, permission_key="cap.alert.read")
    return CapCatalogsPublic(
        categories=[item.value for item in CapCategory],
        response_types=[item.value for item in CapResponseType],
        urgencies=[item.value for item in CapUrgency],
        severities=[item.value for item in CapSeverity],
        certainties=[item.value for item in CapCertainty],
        statuses=[item.value for item in CapStatus],
        message_types=[item.value for item in CapMessageType],
        scopes=[item.value for item in CapScope],
        languages=["en"],
    )


def get_gms_catalogue(*, current_user: User) -> GmsCataloguePublic:
    # Reference data, not sensitive: anyone who can open the CAP desk or the
    # wxproducts desk (app.weather.access) reads the hazard list and colour rules.
    require_any_permission(
        current_user=current_user,
        permission_keys=("cap.alert.read", "app.weather.access"),
    )
    return GmsCataloguePublic(
        hazard_groups=[
            CapHazardGroupPublic(
                label=group.label,
                categories=list(group.categories),
                events=list(group.events),
            )
            for group in catalogue.HAZARD_GROUPS
        ],
        category_labels=[
            CapCategoryLabelPublic(key=category, label=label)
            for category, label in catalogue.CATEGORY_LABELS.items()
        ],
        parishes=[
            CapParishPublic(
                id=parish.id,
                iso_code=parish.iso_code,
                name=parish.name,
                short_name=parish.short_name,
            )
            for parish in catalogue.PARISHES
        ],
        products=[
            CapProductRulePublic(key=product.value, label=label, needs_colour=needs)
            for product, label, needs in catalogue.product_rules()
        ],
        colours=[
            CapColourRulePublic(
                key=colour.value, label=label, awareness_code=code, severity=severity
            )
            for colour, label, code, severity in catalogue.colour_rules()
        ],
        geocode_name=catalogue.GEOCODE_NAME,
    )


async def list_predefined_areas(
    *, session: AsyncSession, current_user: User
) -> list[CapPredefinedAreaPublic]:
    require_permission(current_user=current_user, permission_key="cap.alert.read")
    result = await session.execute(
        select(CapPredefinedArea).order_by(CapPredefinedArea.name).limit(100)
    )
    return [_predefined_area_to_public(area) for area in result.scalars()]


async def create_predefined_area(
    *, session: AsyncSession, current_user: User, payload: CapPredefinedAreaCreate
) -> CapPredefinedAreaPublic:
    require_permission(current_user=current_user, permission_key="cap.areas.manage")
    if await _name_is_taken(session=session, name=payload.name, exclude_id=None):
        raise CapPredefinedAreaNameTakenError()
    area = CapPredefinedArea(
        id=uuid.uuid4(),
        name=payload.name,
        area_desc=payload.area_desc,
        geometry=payload.geometry,
        polygons=payload.polygons,
        multipolygons=payload.multipolygons,
        circles=payload.circles,
        geocodes=[item.model_dump() for item in payload.geocodes],
        is_active=payload.is_active,
    )
    session.add(area)
    _record_audit(
        session=session,
        alert_id=None,
        actor=current_user,
        action="predefined_area.create",
        previous_state=None,
        next_state=None,
        payload={"area_id": str(area.id), "name": area.name},
    )
    await _commit_or_name_taken(session)
    await session.refresh(area)
    return _predefined_area_to_public(area)


async def _name_is_taken(
    *, session: AsyncSession, name: str, exclude_id: uuid.UUID | None
) -> bool:
    query = select(CapPredefinedArea.id).where(CapPredefinedArea.name == name)
    if exclude_id is not None:
        query = query.where(CapPredefinedArea.id != exclude_id)
    return await session.scalar(query.limit(1)) is not None


async def _commit_or_name_taken(session: AsyncSession) -> None:
    """Commit; a name that another request saved first is a 409, not a 500.

    The unique index on the name is the final word when two requests race past
    the check in ``_name_is_taken``.
    """
    try:
        await session.commit()
    except IntegrityError:
        await session.rollback()
        raise CapPredefinedAreaNameTakenError() from None


async def update_predefined_area(
    *,
    session: AsyncSession,
    current_user: User,
    area_id: uuid.UUID,
    payload: CapPredefinedAreaUpdate,
) -> CapPredefinedAreaPublic:
    """Edit a saved area. Alerts keep the geometry they copied when they used it."""
    require_permission(current_user=current_user, permission_key="cap.areas.manage")
    area = await session.get(CapPredefinedArea, area_id)
    if area is None:
        raise CapPredefinedAreaNotFoundError()
    changes = payload.model_dump(exclude_unset=True)
    new_name = changes.get("name")
    if (
        new_name is not None
        and new_name != area.name
        and await _name_is_taken(session=session, name=new_name, exclude_id=area.id)
    ):
        raise CapPredefinedAreaNameTakenError()
    for field, value in changes.items():
        setattr(area, field, value)
    area.updated_at = utc_now()
    # Only the field names go to the audit trail, never the geometry.
    _record_audit(
        session=session,
        alert_id=None,
        actor=current_user,
        action="predefined_area.update",
        previous_state=None,
        next_state=None,
        payload={
            "area_id": str(area.id),
            "name": area.name,
            "changed_fields": sorted(changes),
        },
    )
    await _commit_or_name_taken(session)
    await session.refresh(area)
    return _predefined_area_to_public(area)


async def delete_predefined_area(
    *, session: AsyncSession, current_user: User, area_id: uuid.UUID
) -> None:
    """Delete a saved area. Refused while a PUBLISHED alert uses it.

    Drafts and other unpublished alerts keep their copied geometry; only their
    link to the saved area is cleared.
    """
    require_permission(current_user=current_user, permission_key="cap.areas.manage")
    # Row lock: the check, the unlink and the delete run as one unit, so a draft
    # saving a reference to this area cannot interleave between them.
    area = await session.get(CapPredefinedArea, area_id, with_for_update=True)
    if area is None:
        raise CapPredefinedAreaNotFoundError()
    published_use = await session.scalar(
        select(CapArea.id)
        .join(CapInfo, CapArea.info_id == CapInfo.id)
        .join(CapAlert, CapInfo.alert_id == CapAlert.id)
        .where(
            CapArea.predefined_area_id == area_id,
            CapAlert.lifecycle_state == CapLifecycleState.PUBLISHED,
        )
        .limit(1)
    )
    if published_use is not None:
        raise CapPredefinedAreaInUseError()
    await session.execute(
        sa.update(CapArea)
        .where(CapArea.predefined_area_id == area_id)
        .values(predefined_area_id=None)
    )
    _record_audit(
        session=session,
        alert_id=None,
        actor=current_user,
        action="predefined_area.delete",
        previous_state=None,
        next_state=None,
        payload={"area_id": str(area.id), "name": area.name},
    )
    await session.delete(area)
    await session.commit()


async def list_audit_events(
    *,
    session: AsyncSession,
    current_user: User,
    alert_id: uuid.UUID | None = None,
    skip: int = 0,
    limit: int = 100,
) -> tuple[list[CapAuditEventPublic], int]:
    require_permission(current_user=current_user, permission_key="cap.alert.read")
    base = select(CapAuditEvent)
    if alert_id is not None:
        base = base.where(CapAuditEvent.alert_id == alert_id)
    total = await session.scalar(select(sa.func.count()).select_from(base.subquery()))
    result = await session.execute(
        base.order_by(CapAuditEvent.created_at.desc()).offset(skip).limit(limit)
    )
    events = [
        CapAuditEventPublic.model_validate(event, from_attributes=True)
        for event in result.scalars()
    ]
    return events, total or 0


def _webhook_public(row: CapWebhook) -> CapWebhookPublic:
    return CapWebhookPublic.model_validate(row, from_attributes=True)


def _url_host(url: str) -> str:
    """The host only. The audit trail never stores the secret or the full URL."""
    return urlsplit(url).hostname or ""


async def create_webhook(
    *, session: AsyncSession, current_user: User, payload: CapWebhookCreate
) -> CapWebhookCreated:
    """Register a webhook target. The signing secret is generated here and returned once."""
    require_permission(current_user=current_user, permission_key="cap.webhooks.manage")
    await validate_webhook_url(payload.url)
    secret = secrets.token_urlsafe(32)
    row = CapWebhook(
        name=payload.name,
        url=payload.url,
        secret_ref=webhook_secrets.seal_signing_secret(secret),
        status=CapIntegrationStatus.ACTIVE,
    )
    session.add(row)
    await session.flush()
    _record_audit(
        session=session,
        alert_id=None,
        actor=current_user,
        action="webhook.create",
        previous_state=None,
        next_state=None,
        payload={
            "webhook_id": str(row.id),
            "changed": ["name", "url"],
            "host": _url_host(payload.url),
        },
    )
    await session.commit()
    await session.refresh(row)
    return CapWebhookCreated(**_webhook_public(row).model_dump(), signing_secret=secret)


async def update_webhook(
    *,
    session: AsyncSession,
    current_user: User,
    webhook_id: uuid.UUID,
    payload: CapWebhookUpdate,
) -> CapWebhookPublic:
    """Rename, retarget or disable (``status: INACTIVE``) a webhook. Never returns the secret."""
    require_permission(current_user=current_user, permission_key="cap.webhooks.manage")
    row = await session.get(CapWebhook, webhook_id)
    if row is None:
        raise CapWebhookNotFoundError()
    changes = {
        field: value
        for field, value in payload.model_dump(exclude_unset=True).items()
        if value is not None
    }
    if "url" in changes and changes["url"] != row.url:
        await validate_webhook_url(changes["url"])
    was_active = row.status == CapIntegrationStatus.ACTIVE
    for field, value in changes.items():
        setattr(row, field, value)
    row.updated_at = utc_now()
    session.add(row)
    disabling = was_active and changes.get("status") == CapIntegrationStatus.INACTIVE
    _record_audit(
        session=session,
        alert_id=None,
        actor=current_user,
        action="webhook.disable" if disabling else "webhook.update",
        previous_state=None,
        next_state=None,
        payload={
            "webhook_id": str(row.id),
            "changed": sorted(changes),
            "host": _url_host(row.url),
        },
    )
    await session.commit()
    await session.refresh(row)
    return _webhook_public(row)


async def rotate_webhook_secret(
    *,
    session: AsyncSession,
    current_user: User,
    webhook_id: uuid.UUID,
    payload: CapWebhookRotate,
) -> CapWebhookRotated:
    """Issue a new signing secret; the current one stays valid for ``overlap_hours``.

    The new secret is returned once. A second rotation inside an overlap replaces the
    previous secret (only two secrets are ever active). ``overlap_hours=0`` drops the
    old secret at once.
    """
    require_permission(current_user=current_user, permission_key="cap.webhooks.manage")
    row = await session.get(CapWebhook, webhook_id, with_for_update=True)
    if row is None:
        raise CapWebhookNotFoundError()
    secret = secrets.token_urlsafe(32)
    sealed = webhook_secrets.seal_signing_secret(secret)
    now = utc_now()
    if row.secret_ref and payload.overlap_hours > 0:
        previous = str(row.secret_ref)
        # A legacy plain secret is sealed before it is parked as the previous one.
        row.previous_secret_ref = (
            previous
            if secret_box.is_encrypted(previous)
            else webhook_secrets.seal_signing_secret(previous)
        )
        row.previous_secret_expires_at = now + timedelta(hours=payload.overlap_hours)
    else:
        row.previous_secret_ref = None
        row.previous_secret_expires_at = None
    row.secret_ref = sealed
    row.updated_at = now
    session.add(row)
    _record_audit(
        session=session,
        alert_id=None,
        actor=current_user,
        action="webhook.rotate_secret",
        previous_state=None,
        next_state=None,
        payload={
            "webhook_id": str(row.id),
            "overlap_hours": payload.overlap_hours,
            "host": _url_host(row.url),
        },
    )
    await session.commit()
    await session.refresh(row)
    return CapWebhookRotated(**_webhook_public(row).model_dump(), signing_secret=secret)


async def list_integrations(
    *, session: AsyncSession, current_user: User
) -> dict[str, list[dict[str, object]]]:
    require_permission(
        current_user=current_user, permission_key="cap.integrations.read"
    )
    webhooks = (
        await session.execute(select(CapWebhook).order_by(CapWebhook.name).limit(100))
    ).scalars()
    mqtt_brokers = (
        await session.execute(
            select(CapMqttBroker).order_by(CapMqttBroker.name).limit(100)
        )
    ).scalars()
    jobs = (
        await session.execute(
            select(CapJobEvent).order_by(CapJobEvent.created_at.desc()).limit(100)
        )
    ).scalars()
    return {
        "webhooks": [
            {
                "id": str(item.id),
                "name": item.name,
                "url": item.url,
                "status": item.status.value,
                "event_types": item.event_types,
            }
            for item in webhooks
        ],
        "mqtt_brokers": [
            {
                "id": str(item.id),
                "name": item.name,
                "host": item.host,
                "port": item.port,
                "topic": item.topic,
                "status": item.status.value,
                # No MQTT publisher exists yet, so no broker delivers anything.
                "delivery": "not_configured",
            }
            for item in mqtt_brokers
        ],
        "publish_channels": not_configured_channels(),
        "job_events": [
            {
                "id": str(item.id),
                "kind": item.kind,
                "status": item.status.value,
                "attempts": item.attempts,
                "created_at": item.created_at.isoformat(),
                # For a failed job this is when it last failed.
                "updated_at": item.updated_at.isoformat(),
                "alert_id": str(item.alert_id) if item.alert_id else None,
            }
            for item in jobs
        ],
    }
