import uuid
from datetime import UTC, date, datetime
from email.utils import format_datetime
from functools import partial
from typing import Annotated, Any, TypedDict
from xml.etree import ElementTree as ET

from fastapi import APIRouter, Query, Request, Response, status
from fastapi.responses import RedirectResponse
from sqlalchemy.ext.asyncio import AsyncSession

from src.alert_sources import WeatherSessionDep
from src.cap import (
    attachments,
    cache,
    channel_status,
    delivery,
    dissemination,
    edge_cache,
    escalation,
    event_icons,
    mapping,
    service,
    warning_statistics,
)
from src.cap.geo import alerts_to_feature_collection
from src.cap.gmspro_router import router as gmspro_router
from src.cap.leading import (
    has_started,
    note_on_other_parts,
    part_in_effect,
    part_to_tell,
)
from src.cap.models import CapLifecycleState, CapMessageType, CapStatus
from src.cap.profile_draft_router import router as profile_draft_router
from src.cap.publish.content import format_time
from src.cap.schemas import (
    CapAlertAction,
    CapAlertCreate,
    CapAlertImportRequest,
    CapAlertListPublic,
    CapAlertListPublicView,
    CapAlertPublic,
    CapAlertPublicView,
    CapAlertUpdate,
    CapAuditEventListPublic,
    CapCatalogsPublic,
    CapChannelStatusListPublic,
    CapDeliveryChannelPublic,
    CapDeliveryViewPublic,
    CapDisseminationCreate,
    CapDisseminationEntryPublic,
    CapDisseminationLogPublic,
    CapEmergencyPublish,
    CapEscalationCreate,
    CapEscalationLookup,
    CapEscalationPublic,
    CapEventIconsPublic,
    CapFeedImportCreate,
    CapFeedImportPublic,
    CapFeedImportUpdate,
    CapPostEventReviewCreate,
    CapPostEventReviewPublic,
    CapPredefinedAreaCreate,
    CapPredefinedAreaPublic,
    CapPredefinedAreaUpdate,
    CapPublishAction,
    CapPublishPublic,
    CapReviewRecord,
    CapSettingsPublic,
    CapSettingsUpdate,
    CapStatisticsPublic,
    CapValidationResult,
    CapWebhookCreate,
    CapWebhookCreated,
    CapWebhookPublic,
    CapWebhookRotate,
    CapWebhookRotated,
    CapWebhookUpdate,
    CapWithdrawAction,
    GmsCataloguePublic,
    PublicWarnings,
)
from src.config import settings
from src.dependencies import CurrentUser, SessionDep
from src.hazard_library.ibf_router import router as ibf_router
from src.models import ApiError, ValidationErrorResponse
from src.openapi_responses import AUTHENTICATED, CONFLICT, NOT_FOUND
from src.pagination import PaginationDep
from src.rate_limit import limiter
from src.utils.datetime import utc_now

router = APIRouter(prefix="/cap", tags=["cap"])
router.include_router(profile_draft_router)
router.include_router(gmspro_router)
router.include_router(ibf_router)
public_router = APIRouter(prefix="/api/cap", tags=["cap-public"])
NOT_AS_READ: dict[int | str, dict[str, Any]] = {
    409: {
        "model": ApiError,
        "description": (
            "The step is not possible in the warning's present state, or the saved "
            "warning no longer has the `expected_content_version` that was sent "
            "(code `CAP_ALERT_CHANGED`). Nothing changed."
        ),
    }
}


@router.get(
    "/alerts",
    response_model=CapAlertListPublic,
    summary="List CAP alerts",
    description="Returns a paginated list of CAP alerts accessible to the current user, optionally filtered by lifecycle state.",
    responses={**AUTHENTICATED},
)
async def read_alerts(
    *,
    session: SessionDep,
    current_user: CurrentUser,
    pagination: PaginationDep,
    lifecycle_state: Annotated[CapLifecycleState | None, Query()] = None,
    review_pending: Annotated[
        bool | None,
        Query(
            description=(
                "True lists only self-approved warnings no colleague has "
                "marked reviewed yet."
            )
        ),
    ] = None,
    exclude_cancel: Annotated[
        bool,
        Query(
            description=(
                "True leaves Cancel messages out, so published messages are "
                "the warnings in force."
            )
        ),
    ] = False,
) -> CapAlertListPublic:
    alerts, total = await service.list_alerts(
        session=session,
        current_user=current_user,
        lifecycle_state=lifecycle_state,
        review_pending=review_pending,
        exclude_cancel=exclude_cancel,
        skip=pagination.skip,
        limit=pagination.limit,
    )
    return CapAlertListPublic(
        data=alerts, count=total, page=pagination.page, size=pagination.size
    )


@router.post(
    "/alerts",
    response_model=CapAlertPublic,
    status_code=status.HTTP_201_CREATED,
    summary="Create a CAP alert",
    description="Creates a new CAP alert in the initial draft state for the current user's organisation.",
    responses={**AUTHENTICATED},
)
async def create_alert(
    *, session: SessionDep, current_user: CurrentUser, payload: CapAlertCreate
) -> CapAlertPublic:
    return await service.create_alert(
        session=session, current_user=current_user, payload=payload
    )


@router.get(
    "/escalations",
    response_model=CapEscalationLookup,
    summary="Find the warning raised from a GMS alert",
    description=(
        "Returns the open or published CAP alert linked to a GMS alert product, "
        "or nulls when none was raised. Needs cap.alert.read."
    ),
    responses={**AUTHENTICATED},
)
async def read_escalation(
    *,
    session: SessionDep,
    current_user: CurrentUser,
    product_id: uuid.UUID,
) -> CapEscalationLookup:
    return await escalation.lookup(session, current_user, product_id)


@router.post(
    "/escalations",
    response_model=CapEscalationPublic,
    status_code=status.HTTP_201_CREATED,
    summary="Raise a saved GMS alert to a CAP warning draft",
    description=(
        "Creates a pre-filled CAP draft from one saved GMS alert revision, linked to it "
        "through the GMS source parameters. Returns 200 with the existing warning when a "
        "draft, submitted, approved or published CAP alert already links the product; an "
        "expired or cancelled one does not block. "
        "Needs cap.alert.escalate and product access to the alert's kind."
    ),
    responses={**AUTHENTICATED, **NOT_FOUND},
)
async def create_escalation(
    *,
    # The caller is checked before either database session opens, so a
    # logged-out request is refused even when the weather database is down.
    current_user: CurrentUser,
    session: SessionDep,
    weather_session: WeatherSessionDep,
    payload: CapEscalationCreate,
    response: Response,
) -> CapEscalationPublic:
    result = await escalation.escalate(
        cap_session=session,
        weather_session=weather_session,
        current_user=current_user,
        body=payload,
    )
    if not result.created:
        response.status_code = status.HTTP_200_OK
    return result


@router.post(
    "/alerts/import",
    response_model=CapAlertPublic,
    status_code=status.HTTP_201_CREATED,
    summary="Import a CAP alert from a URL or pasted XML",
    description="Fetches or parses CAP XML from the supplied source and creates an alert draft. Needs `cap.alert.import`. The endpoint is rate limited.",
    responses={**AUTHENTICATED},
)
@limiter.limit("10/minute")
async def import_alert(
    request: Request,
    *,
    session: SessionDep,
    current_user: CurrentUser,
    payload: CapAlertImportRequest,
) -> CapAlertPublic:
    # Throttle the outbound-fetch import endpoint per IP (slowapi reads `request`).
    _ = request
    return await service.import_alert(
        session=session,
        current_user=current_user,
        source=payload.source,
        value=payload.value,
    )


@router.get(
    "/alerts/by-identifier/{identifier}",
    response_model=CapAlertPublic,
    summary="Get a CAP alert by identifier",
    description="Returns one CAP alert by its CAP identifier, with every staff field (schema check, imported marker). Drafts and imports are visible here.",
    responses={**AUTHENTICATED, **NOT_FOUND},
)
async def read_alert_by_identifier(
    *, session: SessionDep, current_user: CurrentUser, identifier: str
) -> CapAlertPublic:
    return await service.get_alert_by_identifier(
        session=session, current_user=current_user, identifier=identifier
    )


@router.get(
    "/alerts/{alert_id}",
    response_model=CapAlertPublic,
    summary="Get a CAP alert",
    description="Returns one CAP alert by its identifier when it is visible to the current user.",
    responses={**AUTHENTICATED, **NOT_FOUND},
)
async def read_alert(
    *, session: SessionDep, current_user: CurrentUser, alert_id: uuid.UUID
) -> CapAlertPublic:
    return await service.get_alert(
        session=session, current_user=current_user, alert_id=alert_id
    )


@router.get(
    "/alerts/{alert_id}/xml",
    response_class=Response,
    summary="Get the CAP XML of an alert for the desk",
    description=(
        "The CAP 1.2 XML of one alert whatever its status (Actual, Exercise, "
        "Test, System) and scope, for signed-in desk users. The public XML "
        "feed serves Actual, Public alerts only. An alert never published "
        "returns an unsigned preview. Requires `cap.alert.read`."
    ),
    responses={
        **AUTHENTICATED,
        **NOT_FOUND,
        200: {"description": "CAP XML document", "content": {"application/xml": {}}},
    },
)
async def read_alert_xml(
    *, session: SessionDep, current_user: CurrentUser, alert_id: uuid.UUID
) -> Response:
    body = await service.get_alert_xml(
        session=session, current_user=current_user, alert_id=alert_id
    )
    return Response(
        content=body,
        media_type="application/xml; charset=utf-8",
        headers={"Cache-Control": "private, no-store"},
    )


@router.patch(
    "/alerts/{alert_id}",
    response_model=CapAlertPublic,
    summary="Update a CAP alert",
    description="Updates editable fields on a CAP alert before it reaches a terminal publication state.",
    responses={**AUTHENTICATED, **NOT_FOUND},
)
async def update_alert(
    *,
    session: SessionDep,
    current_user: CurrentUser,
    alert_id: uuid.UUID,
    payload: CapAlertUpdate,
) -> CapAlertPublic:
    return await service.update_alert(
        session=session,
        current_user=current_user,
        alert_id=alert_id,
        payload=payload,
    )


@router.post(
    "/alerts/{alert_id}/duplicate",
    response_model=CapAlertPublic,
    summary="Duplicate a CAP alert",
    description="Creates a new draft by copying the selected CAP alert and its editable information.",
    responses={**AUTHENTICATED, **NOT_FOUND},
)
async def duplicate_alert(
    *, session: SessionDep, current_user: CurrentUser, alert_id: uuid.UUID
) -> CapAlertPublic:
    return await service.duplicate_alert(
        session=session, current_user=current_user, alert_id=alert_id
    )


@router.post(
    "/alerts/{alert_id}/updates",
    response_model=CapAlertPublic,
    status_code=status.HTTP_201_CREATED,
    summary="Start an Update of a published CAP alert",
    description=(
        "Creates a draft Update that copies the published Alert or Update and "
        "references it (same status, sender and scope). It follows the normal "
        "approval; publishing it supersedes the original. Returns 200 with the "
        "existing draft when an Update of this alert is already being prepared. "
        "Imported alerts and alerts that do not follow the CAP 1.2 schema cannot "
        "be updated. Needs cap.alert.create."
    ),
    responses={
        **AUTHENTICATED,
        **NOT_FOUND,
        409: {
            "model": ApiError,
            "description": "Not published, not an Alert or Update, or imported",
        },
        422: {"model": ApiError, "description": "Does not follow the CAP 1.2 schema"},
    },
)
async def issue_alert_update(
    *,
    session: SessionDep,
    current_user: CurrentUser,
    alert_id: uuid.UUID,
    response: Response,
) -> CapAlertPublic:
    draft, created = await service.issue_update(
        session=session, current_user=current_user, alert_id=alert_id
    )
    if not created:
        response.status_code = status.HTTP_200_OK
    return draft


@router.post(
    "/alerts/{alert_id}/validate",
    response_model=CapValidationResult,
    summary="Validate a CAP alert",
    description="Runs CAP and domain validation against the selected alert and returns field-level validation results.",
    responses={**AUTHENTICATED, **NOT_FOUND},
)
async def validate_alert(
    *, session: SessionDep, current_user: CurrentUser, alert_id: uuid.UUID
) -> CapValidationResult:
    return await service.validate_alert(
        session=session, current_user=current_user, alert_id=alert_id
    )


@router.post(
    "/alerts/{alert_id}/submit",
    response_model=CapAlertPublic,
    summary="Submit a CAP alert",
    description="Submits a validated CAP alert for the next workflow review step.",
    responses={**AUTHENTICATED, **NOT_FOUND, **NOT_AS_READ},
)
async def submit_alert(
    *,
    session: SessionDep,
    current_user: CurrentUser,
    alert_id: uuid.UUID,
    payload: CapAlertAction,
) -> CapAlertPublic:
    return await service.submit_alert(
        session=session,
        current_user=current_user,
        alert_id=alert_id,
        payload=payload,
    )


@router.post(
    "/alerts/{alert_id}/reviews",
    response_model=CapAlertPublic,
    summary="Record a review of a CAP alert",
    description=(
        "Records an optional review by someone other than the author: "
        "`reviewed` or `changes_requested`, with a note. Never changes the "
        "alert's state. On a self-approved warning, `reviewed` also records who "
        "reviewed it and when, and ends its review pending. Requires "
        "`cap.alert.review`. Audited."
    ),
    responses={
        **AUTHENTICATED,
        **NOT_FOUND,
        403: {
            "model": ApiError,
            "description": "Missing permission, or the author reviewing their own alert",
        },
        409: {"model": ApiError, "description": "Alert is cancelled or expired"},
    },
)
async def record_alert_review(
    *,
    session: SessionDep,
    current_user: CurrentUser,
    alert_id: uuid.UUID,
    payload: CapReviewRecord,
) -> CapAlertPublic:
    return await service.record_review(
        session=session,
        current_user=current_user,
        alert_id=alert_id,
        payload=payload,
    )


@router.get(
    "/alerts/{alert_id}/delivery",
    response_model=CapDeliveryViewPublic,
    summary="Read a warning's per-channel delivery status",
    description=(
        "Each delivery channel of one warning (public feed, email, push, "
        "webhooks, social image, WIS2) with its status, attempts, last error "
        "class and times. Never returns provider messages or recipients. "
        "Requires `cap.alert.read`."
    ),
    responses={**AUTHENTICATED, **NOT_FOUND},
)
async def get_alert_delivery(
    *, session: SessionDep, current_user: CurrentUser, alert_id: uuid.UUID
) -> CapDeliveryViewPublic:
    return await delivery.get_delivery(
        session=session, current_user=current_user, alert_id=alert_id
    )


@router.post(
    "/alerts/{alert_id}/delivery/{channel}/retry",
    response_model=CapDeliveryChannelPublic,
    summary="Retry a failed delivery channel",
    description=(
        "Makes the newest failed job of one channel (email, push, webhooks, "
        "social) due again at once, with its attempts reset. Refused with 409 "
        "unless that job failed, so a pending or running job is never doubled. "
        "Requires `cap.delivery.retry` (elevated: two-step sign-in). Audited."
    ),
    responses={
        **AUTHENTICATED,
        **NOT_FOUND,
        409: {"model": ApiError, "description": "The channel did not fail"},
    },
)
async def retry_alert_delivery(
    *,
    session: SessionDep,
    current_user: CurrentUser,
    alert_id: uuid.UUID,
    channel: str,
) -> CapDeliveryChannelPublic:
    return await delivery.retry_channel(
        session=session,
        current_user=current_user,
        alert_id=alert_id,
        channel=channel,
    )


@router.get(
    "/alerts/{alert_id}/dissemination",
    response_model=CapDisseminationLogPublic,
    summary="Read a warning's dissemination log and review notes",
    description=(
        "The channels, times and people recorded for one warning, and the "
        "post-event review notes, each with the name of the person who recorded it. "
        "Requires `cap.alert.read`."
    ),
    responses={**AUTHENTICATED, **NOT_FOUND},
)
async def get_alert_dissemination(
    *, session: SessionDep, current_user: CurrentUser, alert_id: uuid.UUID
) -> CapDisseminationLogPublic:
    return await dissemination.get_log(
        session=session, current_user=current_user, alert_id=alert_id
    )


@router.post(
    "/alerts/{alert_id}/dissemination",
    response_model=CapDisseminationEntryPublic,
    status_code=status.HTTP_201_CREATED,
    summary="Record a channel a warning was disseminated on",
    description=(
        "Appends one line to the warning's dissemination log: channel, time and "
        "recipient. The recorder is the signed-in user. Needs a published, "
        "expired or cancelled warning. The time may be at most five minutes ahead "
        "and not before the minute the warning was published. "
        "Requires `cap.dissemination.record`. Audited."
    ),
    responses={
        **AUTHENTICATED,
        **NOT_FOUND,
        409: {"model": ApiError, "description": "Warning was never published"},
        422: {
            "model": ValidationErrorResponse,
            "description": "The time is in the future or before the warning was "
            "published (`errors` says which), or the request is malformed",
        },
    },
)
async def record_alert_dissemination(
    *,
    session: SessionDep,
    current_user: CurrentUser,
    alert_id: uuid.UUID,
    payload: CapDisseminationCreate,
) -> CapDisseminationEntryPublic:
    return await dissemination.record_dissemination(
        session=session,
        current_user=current_user,
        alert_id=alert_id,
        payload=payload,
    )


@router.post(
    "/alerts/{alert_id}/post-event-reviews",
    response_model=CapPostEventReviewPublic,
    status_code=status.HTTP_201_CREATED,
    summary="Add a post-event review note to a closed warning",
    description=(
        "Adds a review note once the warning has expired or been cancelled. A blank "
        "note is refused. "
        "Nobody else has to sign it off. Requires `cap.postevent.record`. Audited."
    ),
    responses={
        **AUTHENTICATED,
        **NOT_FOUND,
        409: {"model": ApiError, "description": "Warning has not closed yet"},
    },
)
async def record_alert_post_event_review(
    *,
    session: SessionDep,
    current_user: CurrentUser,
    alert_id: uuid.UUID,
    payload: CapPostEventReviewCreate,
) -> CapPostEventReviewPublic:
    return await dissemination.record_post_event_review(
        session=session,
        current_user=current_user,
        alert_id=alert_id,
        payload=payload,
    )


@router.post(
    "/alerts/{alert_id}/approve",
    response_model=CapAlertPublic,
    summary="Approve a CAP alert",
    description=(
        "Approves a submitted CAP alert and advances it toward publication. "
        "The author, or anyone who edited the content, may approve it only while "
        "the CAP approval policy allows self-approval: the alert is then marked "
        "self-approved with its review pending, and publishing is not delayed. "
        "With the policy off that approval is refused (403, code "
        "`CAP_SELF_APPROVAL_NOT_ALLOWED`). A colleague who did not edit it is "
        "never affected."
    ),
    responses={
        **AUTHENTICATED,
        **NOT_FOUND,
        403: {
            "model": ApiError,
            "description": (
                "Missing `cap.alert.approve`, or the approval policy does not "
                "allow approving your own warning "
                "(code `CAP_SELF_APPROVAL_NOT_ALLOWED`)."
            ),
        },
        **NOT_AS_READ,
    },
)
async def approve_alert(
    *,
    session: SessionDep,
    current_user: CurrentUser,
    alert_id: uuid.UUID,
    payload: CapAlertAction,
) -> CapAlertPublic:
    return await service.approve_alert(
        session=session,
        current_user=current_user,
        alert_id=alert_id,
        payload=payload,
    )


@router.post(
    "/alerts/{alert_id}/publish",
    response_model=CapPublishPublic,
    summary="Publish a CAP alert",
    description="Publishes a CAP alert and returns the alert together with its generated publication snapshot.",
    responses={**AUTHENTICATED, **NOT_FOUND, **NOT_AS_READ},
)
async def publish_alert(
    *,
    session: SessionDep,
    current_user: CurrentUser,
    alert_id: uuid.UUID,
    payload: CapPublishAction,
) -> CapPublishPublic:
    alert, snapshot = await service.publish_alert(
        session=session,
        current_user=current_user,
        alert_id=alert_id,
        payload=payload,
    )
    return CapPublishPublic(alert=alert, snapshot=snapshot)


@router.post(
    "/alerts/{alert_id}/emergency-publish",
    response_model=CapPublishPublic,
    summary="Emergency-publish a CAP alert without approval",
    description="Duty-supervisor only (cap.alert.publish_emergency). Publishes a draft, submitted or approved alert without approval. A reason is mandatory and the action is always audited as emergency_publish.",
    responses={**AUTHENTICATED, **NOT_FOUND, **NOT_AS_READ},
)
async def emergency_publish_alert(
    *,
    session: SessionDep,
    current_user: CurrentUser,
    alert_id: uuid.UUID,
    payload: CapEmergencyPublish,
) -> CapPublishPublic:
    alert, snapshot = await service.emergency_publish_alert(
        session=session,
        current_user=current_user,
        alert_id=alert_id,
        payload=payload,
    )
    return CapPublishPublic(alert=alert, snapshot=snapshot)


@router.post(
    "/alerts/{alert_id}/cancel",
    response_model=CapAlertPublic,
    summary="Cancel a CAP alert",
    description="Cancels the selected CAP alert and records the supplied workflow reason.",
    responses={**AUTHENTICATED, **NOT_FOUND},
)
async def cancel_alert(
    *,
    session: SessionDep,
    current_user: CurrentUser,
    alert_id: uuid.UUID,
    payload: CapWithdrawAction,
) -> CapAlertPublic:
    return await service.cancel_alert(
        session=session,
        current_user=current_user,
        alert_id=alert_id,
        payload=payload,
    )


@router.post(
    "/alerts/{alert_id}/expire",
    response_model=CapAlertPublic,
    summary="Expire a CAP alert",
    description="Marks the selected CAP alert as expired and records the supplied workflow reason.",
    responses={**AUTHENTICATED, **NOT_FOUND},
)
async def expire_alert(
    *,
    session: SessionDep,
    current_user: CurrentUser,
    alert_id: uuid.UUID,
    payload: CapWithdrawAction,
) -> CapAlertPublic:
    return await service.expire_alert(
        session=session,
        current_user=current_user,
        alert_id=alert_id,
        payload=payload,
    )


@router.get(
    "/settings",
    response_model=CapSettingsPublic,
    summary="Get CAP settings",
    description="Returns CAP publication and workflow settings. Needs `cap.settings.read`.",
    responses={**AUTHENTICATED},
)
async def read_cap_settings(
    *, session: SessionDep, current_user: CurrentUser
) -> CapSettingsPublic:
    return await service.read_settings(session=session, current_user=current_user)


@router.patch(
    "/settings",
    response_model=CapSettingsPublic,
    summary="Update CAP settings",
    description="Updates CAP publication and workflow settings for the current user's organisation. Needs `cap.settings.manage`.",
    responses={**AUTHENTICATED},
)
async def update_cap_settings(
    *, session: SessionDep, current_user: CurrentUser, payload: CapSettingsUpdate
) -> CapSettingsPublic:
    return await service.update_settings(
        session=session, current_user=current_user, payload=payload
    )


@router.get(
    "/catalogs",
    response_model=CapCatalogsPublic,
    summary="List CAP catalogues",
    description="Returns the controlled CAP values available to the current user when composing or reviewing an alert.",
    responses={**AUTHENTICATED},
)
async def read_catalogs(*, current_user: CurrentUser) -> CapCatalogsPublic:
    return service.get_catalogs(current_user=current_user)


@router.get(
    "/gms-catalogue",
    response_model=GmsCataloguePublic,
    summary="Read the GMS warning catalogue",
    description="Returns the hazard list, parish geocodes, and the product and colour rules the warning desk uses. The rules are owned by GMS and change only through a reviewed code change.",
    responses={**AUTHENTICATED},
)
async def read_gms_catalogue(*, current_user: CurrentUser) -> GmsCataloguePublic:
    return service.get_gms_catalogue(current_user=current_user)


@router.get(
    "/areas/predefined",
    response_model=list[CapPredefinedAreaPublic],
    summary="List predefined CAP areas",
    description="Returns predefined geographic areas available for selection in CAP alerts.",
    responses={**AUTHENTICATED},
)
async def read_predefined_areas(
    *, session: SessionDep, current_user: CurrentUser
) -> list[CapPredefinedAreaPublic]:
    return await service.list_predefined_areas(
        session=session, current_user=current_user
    )


@router.post(
    "/areas/predefined",
    response_model=CapPredefinedAreaPublic,
    status_code=status.HTTP_201_CREATED,
    summary="Create a predefined CAP area",
    description="Creates a reusable geographic area for future CAP alerts. A name already in use is refused (409). Needs `cap.areas.manage`.",
    responses={**AUTHENTICATED, **CONFLICT},
)
async def create_predefined_area(
    *,
    session: SessionDep,
    current_user: CurrentUser,
    payload: CapPredefinedAreaCreate,
) -> CapPredefinedAreaPublic:
    return await service.create_predefined_area(
        session=session, current_user=current_user, payload=payload
    )


@router.post(
    "/webhooks",
    response_model=CapWebhookCreated,
    status_code=status.HTTP_201_CREATED,
    summary="Register a CAP webhook",
    description=(
        "Registers a public https receiver for CAP events. The signing secret is "
        "returned once in this response and cannot be read again. Needs `cap.webhooks.manage`."
    ),
    responses={**AUTHENTICATED, 422: {"description": "URL refused"}},
)
async def create_webhook(
    *, session: SessionDep, current_user: CurrentUser, payload: CapWebhookCreate
) -> CapWebhookCreated:
    return await service.create_webhook(
        session=session, current_user=current_user, payload=payload
    )


@router.patch(
    "/webhooks/{webhook_id}",
    response_model=CapWebhookPublic,
    summary="Update a CAP webhook",
    description=(
        "Renames or retargets a webhook, or disables it with status INACTIVE. "
        "The signing secret is never changed or returned here. Needs `cap.webhooks.manage`."
    ),
    responses={
        **AUTHENTICATED,
        **NOT_FOUND,
        422: {"description": "URL refused"},
    },
)
async def update_webhook(
    *,
    session: SessionDep,
    current_user: CurrentUser,
    webhook_id: uuid.UUID,
    payload: CapWebhookUpdate,
) -> CapWebhookPublic:
    return await service.update_webhook(
        session=session,
        current_user=current_user,
        webhook_id=webhook_id,
        payload=payload,
    )


@router.post(
    "/webhooks/{webhook_id}/rotate-secret",
    response_model=CapWebhookRotated,
    summary="Rotate a CAP webhook signing secret",
    description=(
        "Issues a new signing secret, returned once. The previous secret keeps working "
        "for `overlap_hours` (default 72, 0 to 720; 0 cuts it off at once): `X-Cap-Signature-V2` then carries "
        "a signature for each secret and `X-Cap-Signature` stays signed with the previous "
        "one. Needs `cap.webhooks.manage`."
    ),
    responses={**AUTHENTICATED, **NOT_FOUND},
)
async def rotate_webhook_secret(
    *,
    session: SessionDep,
    current_user: CurrentUser,
    webhook_id: uuid.UUID,
    payload: CapWebhookRotate = CapWebhookRotate(),
) -> CapWebhookRotated:
    return await service.rotate_webhook_secret(
        session=session,
        current_user=current_user,
        webhook_id=webhook_id,
        payload=payload,
    )


@router.patch(
    "/areas/predefined/{area_id}",
    response_model=CapPredefinedAreaPublic,
    summary="Update a predefined CAP area",
    description="Edits a saved geographic area. Alerts that already copied it keep their geometry. Needs `cap.areas.manage`.",
    responses={**AUTHENTICATED, **NOT_FOUND, **CONFLICT},
)
async def update_predefined_area(
    *,
    session: SessionDep,
    current_user: CurrentUser,
    area_id: uuid.UUID,
    payload: CapPredefinedAreaUpdate,
) -> CapPredefinedAreaPublic:
    return await service.update_predefined_area(
        session=session, current_user=current_user, area_id=area_id, payload=payload
    )


@router.delete(
    "/areas/predefined/{area_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Delete a predefined CAP area",
    description="Deletes a saved geographic area. Refused (409) while a published alert uses it. Needs `cap.areas.manage`.",
    responses={**AUTHENTICATED, **NOT_FOUND, **CONFLICT},
)
async def delete_predefined_area(
    *, session: SessionDep, current_user: CurrentUser, area_id: uuid.UUID
) -> None:
    await service.delete_predefined_area(
        session=session, current_user=current_user, area_id=area_id
    )


@router.get(
    "/integrations",
    summary="List integrations",
    description="Return configured webhooks, MQTT brokers, and recent job events. Needs `cap.integrations.read`.",
    responses={**AUTHENTICATED},
)
async def read_integrations(
    *, session: SessionDep, current_user: CurrentUser
) -> dict[str, list[dict[str, object]]]:
    return await service.list_integrations(session=session, current_user=current_user)


@router.get(
    "/channel-status",
    response_model=CapChannelStatusListPublic,
    summary="Read when each outbound CAP channel last published",
    description=(
        "Last successful and last failed delivery per channel (public feed, "
        "email, push, webhooks, social image) from stored data, never from a "
        "queued job. WMO Alert Hub, Google Public Alerts and the radio "
        "acknowledgement report `not_connected` with no time. Needs "
        "`cap.integrations.read`."
    ),
    responses={**AUTHENTICATED},
)
async def read_channel_status(
    *, session: SessionDep, current_user: CurrentUser
) -> CapChannelStatusListPublic:
    return await channel_status.get_channel_status(
        session=session, current_user=current_user
    )


@router.get(
    "/audit",
    response_model=CapAuditEventListPublic,
    summary="List CAP audit events",
    description="Returns a paginated audit trail for CAP activity, optionally filtered to one alert.",
    responses={**AUTHENTICATED},
)
async def read_audit(
    *,
    session: SessionDep,
    current_user: CurrentUser,
    pagination: PaginationDep,
    alert_id: Annotated[uuid.UUID | None, Query()] = None,
) -> CapAuditEventListPublic:
    events, total = await service.list_audit_events(
        session=session,
        current_user=current_user,
        alert_id=alert_id,
        skip=pagination.skip,
        limit=pagination.limit,
    )
    return CapAuditEventListPublic(
        data=events, count=total, page=pagination.page, size=pagination.size
    )


StatisticsStart = Annotated[
    date | None,
    Query(description="First day (Grenada time). Defaults to twelve months back."),
]
StatisticsEnd = Annotated[
    date | None, Query(description="Last day (Grenada time). Defaults to today.")
]
StatisticsHazard = Annotated[
    str | None,
    Query(
        max_length=255,
        description="Only warnings whose CAP event is exactly this text.",
    ),
]


@router.get(
    "/statistics",
    response_model=CapStatisticsPublic,
    summary="Count published warnings by hazard, colour, parish and month",
    description=(
        "Counts published Actual alerts (expired and cancelled ones included; "
        "updates, cancellations, exercises and tests excluded) whose publish time "
        "falls in the period, by CAP event, GMS colour, parish and month. Every "
        "colour, parish and month is listed, with zero when it has none. A warning "
        "counts once in the colour table, at its highest colour; a warning with "
        "several hazards or parishes counts in each. Periods start no earlier than "
        "2000-01-01 and end no later than a year after today. Needs cap.alert.read."
    ),
    responses={**AUTHENTICATED, 422: {"description": "Invalid period"}},
)
async def read_statistics(
    *,
    session: SessionDep,
    current_user: CurrentUser,
    start: StatisticsStart = None,
    end: StatisticsEnd = None,
    hazard: StatisticsHazard = None,
) -> CapStatisticsPublic:
    return await warning_statistics.read_statistics(
        session=session,
        current_user=current_user,
        start=start,
        end=end,
        hazard=hazard,
    )


@router.get(
    "/statistics/export.csv",
    response_class=Response,
    status_code=status.HTTP_200_OK,
    summary="Export the warning statistics as CSV",
    description=(
        "The same counts as the statistics endpoint, as a spreadsheet-ready "
        "download (text/csv, UTF-8, columns table, key, label, count; the first "
        "data row is the total). Needs cap.alert.read."
    ),
    responses={
        **AUTHENTICATED,
        200: {"content": {"text/csv": {"schema": {"type": "string"}}}},
        422: {"description": "Invalid period"},
    },
)
async def export_statistics_csv(
    *,
    session: SessionDep,
    current_user: CurrentUser,
    start: StatisticsStart = None,
    end: StatisticsEnd = None,
    hazard: StatisticsHazard = None,
) -> Response:
    statistics = await warning_statistics.read_statistics(
        session=session,
        current_user=current_user,
        start=start,
        end=end,
        hazard=hazard,
    )
    return Response(
        content=warning_statistics.statistics_csv(statistics),
        media_type="text/csv; charset=utf-8",
        headers={
            "Content-Disposition": (
                "attachment; "
                f'filename="cap-warning-statistics-{statistics.start}-{statistics.end}.csv"'
            )
        },
    )


@router.get(
    "/feeds",
    response_model=list[CapFeedImportPublic],
    summary="List CAP feed sources",
    description="Returns configured external CAP feed sources. Needs `cap.feed.read`.",
    responses={**AUTHENTICATED},
)
async def read_feeds(
    *, session: SessionDep, current_user: CurrentUser
) -> list[CapFeedImportPublic]:
    feeds = await service.list_feeds(session=session, current_user=current_user)
    return [mapping.feed_to_public(f) for f in feeds]


@router.post(
    "/feeds",
    response_model=CapFeedImportPublic,
    status_code=status.HTTP_201_CREATED,
    summary="Register an external CAP feed source",
    description="Registers an external CAP feed source for scheduled ingestion.",
    responses={**AUTHENTICATED},
)
async def create_feed(
    *, session: SessionDep, current_user: CurrentUser, payload: CapFeedImportCreate
) -> CapFeedImportPublic:
    feed = await service.create_feed(
        session=session, current_user=current_user, payload=payload
    )
    return mapping.feed_to_public(feed)


@router.patch(
    "/feeds/{feed_id}",
    response_model=CapFeedImportPublic,
    summary="Update a CAP feed source",
    description="Updates the configuration of an existing external CAP feed source.",
    responses={**AUTHENTICATED, **NOT_FOUND},
)
async def update_feed(
    *,
    session: SessionDep,
    current_user: CurrentUser,
    feed_id: uuid.UUID,
    payload: CapFeedImportUpdate,
) -> CapFeedImportPublic:
    feed = await service.update_feed(
        session=session, current_user=current_user, feed_id=feed_id, payload=payload
    )
    return mapping.feed_to_public(feed)


@router.delete(
    "/feeds/{feed_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Delete an external CAP feed source",
    description="Deletes an external CAP feed source and stops its scheduled ingestion. Needs `cap.feed.delete`.",
    responses={**AUTHENTICATED, **NOT_FOUND},
)
async def delete_feed(
    *, session: SessionDep, current_user: CurrentUser, feed_id: uuid.UUID
) -> None:
    await service.delete_feed(
        session=session, current_user=current_user, feed_id=feed_id
    )


def _public_list_view(result: CapAlertListPublic) -> CapAlertListPublicView:
    """The anonymous view of a list: staff-only fields are left out."""
    return CapAlertListPublicView.model_validate(result.model_dump())


@public_router.get(
    "/warnings",
    response_model=PublicWarnings,
    responses={503: {"description": "Warning feed unavailable"}},
    summary="List public CAP warnings",
    description="Returns the public warning feed without requiring authentication.",
)
async def read_public_warnings(*, session: SessionDep, response: Response) -> Any:
    from pydantic import ValidationError
    from sqlalchemy.exc import SQLAlchemyError

    from src.exceptions import AppException

    async def _produce() -> dict[str, Any]:
        result = await service.public_warnings(session=session)
        return result.model_dump(mode="json")

    response.headers["Cache-Control"] = "no-store"
    try:
        # Server-side only (the browser is told no-store). Publish and withdraw
        # invalidate the key; the TTL covers alerts that end by time alone.
        return await cache.cached_json(
            cache.PUBLIC_WARNINGS, cache.PUBLIC_FEED_TTL_SECONDS, _produce
        )
    except SQLAlchemyError, OSError, TimeoutError, ValidationError:
        raise AppException("Warning information is unavailable", 503)


@public_router.get(
    "/event-icons",
    response_model=CapEventIconsPublic,
    summary="List the OCHA icon of each CAP event",
    description="Returns each warning event's OASIS event term and OCHA icon, with the credit line to show in the footer. Empty (enabled false) while the cap-oasis-event-terms flag is off.",
)
async def read_event_icons(
    *, session: SessionDep, response: Response
) -> CapEventIconsPublic:
    result = await event_icons.event_icon_catalogue(session)
    response.headers["Cache-Control"] = edge_cache.ICONS
    return result


@public_router.get(
    "/latest-active",
    response_model=CapAlertListPublicView,
    summary="List active public CAP alerts",
    description="Returns currently active public CAP alerts. The response is briefly cached for public feed consumers.",
)
async def read_public_latest_active(*, session: SessionDep, response: Response) -> Any:
    async def _produce() -> dict[str, Any]:
        result = await service.public_latest_active(session=session)
        return _public_list_view(result).model_dump(mode="json")

    started = utc_now()
    result = await cache.cached_json(
        cache.PUBLIC_LATEST_ACTIVE, cache.PUBLIC_FEED_TTL_SECONDS, _produce
    )
    response.headers["Cache-Control"] = edge_cache.undated(
        started=started, now=utc_now()
    )
    return result


@public_router.get(
    "/alerts",
    response_model=CapAlertListPublicView,
    summary="List public CAP alerts",
    description="Returns all public CAP alerts available through the public feed.",
)
async def read_public_alerts(*, session: SessionDep, response: Response) -> Any:
    async def _produce() -> dict[str, Any]:
        result = await service.public_all_alerts(session=session)
        return _public_list_view(result).model_dump(mode="json")

    started = utc_now()
    result = await cache.cached_json(
        cache.PUBLIC_ALERTS, cache.PUBLIC_FEED_TTL_SECONDS, _produce
    )
    response.headers["Cache-Control"] = edge_cache.undated(
        started=started, now=utc_now()
    )
    return result


@public_router.get(
    "/past",
    response_model=CapAlertListPublicView,
    summary="List past public CAP alerts",
    description="Returns previously published public CAP alerts from the public feed.",
)
async def read_public_past_alerts(*, session: SessionDep, response: Response) -> Any:
    async def _produce() -> dict[str, Any]:
        result = await service.public_past_alerts(session=session)
        return _public_list_view(result).model_dump(mode="json")

    started = utc_now()
    result = await cache.cached_json(
        cache.PUBLIC_PAST, cache.PUBLIC_FEED_TTL_SECONDS, _produce
    )
    response.headers["Cache-Control"] = edge_cache.undated(
        started=started, now=utc_now()
    )
    return result


@public_router.get(
    "/alerts/{identifier}",
    response_model=CapAlertPublicView,
    summary="Get a public CAP alert",
    description="Returns one published public CAP alert by its CAP identifier.",
    responses={**NOT_FOUND},
)
async def read_public_alert(
    *, session: SessionDep, response: Response, identifier: str
) -> Any:
    async def _produce() -> dict[str, Any]:
        alert = await service.public_alert_by_identifier(
            session=session, identifier=identifier
        )
        view = CapAlertPublicView.model_validate(alert.model_dump())
        return view.model_dump(mode="json")

    started = utc_now()
    result = await cache.cached_json(
        cache.public_alert_key(identifier), cache.PUBLIC_FEED_TTL_SECONDS, _produce
    )
    response.headers["Cache-Control"] = edge_cache.undated(
        started=started, now=utc_now()
    )
    return result


@public_router.get(
    "/alerts/{identifier}/attachments/{kind}",
    operation_id="capDownloadPublicAttachment",
    response_class=RedirectResponse,
    status_code=307,
    responses={
        404: {"model": ApiError, "description": "Public attachment not available"}
    },
    summary="Download a generated public CAP attachment",
    description="Checks the public alert scope and publication lifecycle, then redirects to a private-storage URL valid for 60 seconds. Actual alerts only; PDF, social image and map only.",
)
async def download_public_attachment(
    *, session: SessionDep, identifier: str, kind: attachments.AttachmentKind
) -> RedirectResponse:
    url = await attachments.download_url(session, identifier, kind)
    return RedirectResponse(url, headers={"Cache-Control": "no-store"})


class _KeptFeed(TypedDict):
    """A feed as Redis holds it, with what its cache header needs."""

    body: Any
    warns: bool
    ends: str | None


def _kept_feed(body: Any, alerts: list[CapAlertPublic], now: datetime) -> _KeptFeed:
    """``alerts``: the warnings that ``body`` shows, no others."""
    ends = edge_cache.first_change(alerts, now)
    return _KeptFeed(
        body=body,
        warns=edge_cache.has_warning(alerts, now),
        ends=ends.isoformat() if ends else None,
    )


def _dated_feed_header(feed: _KeptFeed, started: datetime) -> str:
    return edge_cache.dated_feed(
        warns=feed["warns"],
        ends=datetime.fromisoformat(feed["ends"]) if feed["ends"] else None,
        started=started,
        now=utc_now(),
    )


async def _active_areas(session: AsyncSession) -> _KeptFeed:
    now = utc_now()
    alerts = await service.public_latest_active(session=session)
    actual = [alert for alert in alerts.data if alert.status == CapStatus.ACTUAL]
    areas = alerts_to_feature_collection(actual, now=now)
    feed = _kept_feed(
        # A kept copy must tell its age; GeoJSON allows members of our own.
        {**areas, "generated_at": f"{now.isoformat(timespec='seconds')}Z"},
        actual,
        now,
    )
    # A warning that starts later colours nothing yet, so the map would look clear.
    feed["warns"] = feed["warns"] and bool(areas["features"])
    return feed


async def _areas_feed(session: AsyncSession, response: Response) -> dict[str, Any]:
    started = utc_now()
    feed: _KeptFeed = await cache.cached_json(
        cache.PUBLIC_GEOJSON,
        cache.PUBLIC_FEED_TTL_SECONDS,
        partial(_active_areas, session),
    )
    response.headers["Cache-Control"] = _dated_feed_header(feed, started)
    body: dict[str, Any] = feed["body"]
    return body


@public_router.get(
    "/alerts.geojson",
    summary="Get active CAP alerts as GeoJSON",
    description="Returns active Actual public CAP alerts as a GeoJSON feature collection for map clients.",
)
async def read_alerts_geojson(*, session: SessionDep, response: Response) -> Any:
    return await _areas_feed(session, response)


@public_router.get(
    "/active-map",
    summary="Get the active CAP map",
    description="Returns the cached GeoJSON feature collection of active Actual public CAP alerts.",
)
async def read_active_map(*, session: SessionDep, response: Response) -> dict[str, Any]:
    # Same payload as /alerts.geojson, from the same kept copy.
    return await _areas_feed(session, response)


RSS_ENTRIES = 100


def _rss_entries(
    active: list[CapAlertPublic], cancels: list[CapAlertPublic]
) -> tuple[list[CapAlertPublic], list[CapAlertPublic]]:
    """The warnings the feed shows, and all its entries, the newest first.

    Cancellations only get the places that the warnings leave: a warning in effect must
    not drop out because many others were cancelled after it.
    """

    def newest(alerts: list[CapAlertPublic]) -> list[CapAlertPublic]:
        return sorted(alerts, key=lambda alert: alert.sent, reverse=True)

    shown = newest(active)[:RSS_ENTRIES]
    return shown, newest([*shown, *newest(cancels)[: RSS_ENTRIES - len(shown)]])


@public_router.get(
    "/rss.xml",
    response_class=Response,
    responses={
        200: {"description": "RSS feed", "content": {"application/rss+xml": {}}}
    },
    summary="Get the public CAP RSS feed",
    description="Returns active Actual public CAP alerts and Actual Cancel messages published in the last 24 hours as RSS 2.0.",
)
async def read_rss(*, session: SessionDep) -> Response:
    async def _produce() -> _KeptFeed:
        now = utc_now()
        alerts = await service.public_latest_active(session=session)
        cancels = await service.public_recent_cancels(session=session)
        active = [alert for alert in alerts.data if alert.status == CapStatus.ACTUAL]
        shown, entries = _rss_entries(active, cancels)
        return _kept_feed(_rss_xml(entries, written=now), shown, now)

    started = utc_now()
    feed: _KeptFeed = await cache.cached_json(
        cache.PUBLIC_RSS, cache.PUBLIC_FEED_TTL_SECONDS, _produce
    )
    return Response(
        content=feed["body"],
        media_type="application/rss+xml; charset=utf-8",
        headers={"Cache-Control": _dated_feed_header(feed, started)},
    )


@public_router.get(
    "/{identifier}.xml",
    response_class=Response,
    responses={
        **NOT_FOUND,
        200: {"description": "CAP XML document", "content": {"application/xml": {}}},
    },
    summary="Get a public CAP XML document",
    description="Returns the latest published CAP XML document for the supplied alert identifier.",
)
async def read_cap_xml(*, session: SessionDep, identifier: str) -> Response:
    async def _produce() -> str:
        snapshot = await service.latest_snapshot_for_identifier(
            session=session, identifier=identifier
        )
        return snapshot.xml

    started = utc_now()
    body = await cache.cached_text(
        cache.public_xml_key(identifier), cache.PUBLIC_FEED_TTL_SECONDS, _produce
    )
    return Response(
        content=body,
        media_type="application/xml; charset=utf-8",
        headers={"Cache-Control": edge_cache.undated(started=started, now=utc_now())},
    )


def _absolute_link(path: str) -> str:
    """Feed readers and the WMO Alert Hub need absolute links; API paths are rooted at the API host."""
    if path.startswith(("http://", "https://")):
        return path
    base = str(settings.API_BASE_URL or "").rstrip("/")
    return f"{base}{path}" if base else path


def _rss_date(moment: datetime) -> str:
    """The date format of RSS. A stored time has no zone and is UTC."""
    in_utc = moment.astimezone(UTC) if moment.tzinfo else moment.replace(tzinfo=UTC)
    return format_datetime(in_utc, usegmt=True)


def _rss_xml(alerts: list[CapAlertPublic], *, written: datetime) -> str:
    rss = ET.Element("rss", version="2.0")
    channel = ET.SubElement(rss, "channel")
    ET.SubElement(channel, "title").text = "Grenada CAP Alerts"
    ET.SubElement(channel, "link").text = _absolute_link("/api/cap/latest-active")
    ET.SubElement(channel, "description").text = (
        "Active CAP alerts and recent cancellation messages. "
        f"Written {format_time(written)}."
    )
    ET.SubElement(channel, "lastBuildDate").text = _rss_date(written)

    for alert in alerts:
        now = utc_now()
        first_info = part_in_effect(alert.info, now) or part_to_tell(alert.info, now)
        item = ET.SubElement(channel, "item")
        if alert.msg_type == CapMessageType.CANCEL:
            referenced = (
                alert.references[0].identifier if alert.references else alert.identifier
            )
            title = f"Cancelled: {referenced}"
        else:
            title = first_info.headline if first_info else alert.identifier
        ET.SubElement(item, "title").text = title
        ET.SubElement(item, "guid").text = alert.identifier
        ET.SubElement(item, "link").text = _absolute_link(
            alert.xml_url or f"/api/cap/{alert.identifier}.xml"
        )
        ET.SubElement(item, "pubDate").text = _rss_date(alert.sent)
        text = [first_info.description if first_info else alert.note or ""]
        if first_info and not has_started(first_info, now):
            text.insert(0, f"Starts {format_time(first_info.effective)}.")
        cancelled = alert.msg_type == CapMessageType.CANCEL
        if note := note_on_other_parts(
            alert.info, first_info, now, cancelled=cancelled
        ):
            text.append(note)
        ET.SubElement(item, "description").text = "\n\n".join(text)

    return ET.tostring(rss, encoding="unicode", xml_declaration=True)
