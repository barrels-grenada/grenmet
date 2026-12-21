"""Raise a saved GMS alert to a pre-filled CAP warning draft (ADR-0051).

GMS alerts are green only; yellow, orange and red are CAP warnings. A
forecaster presses "Raise to warning" and this module turns one saved alert
revision into a CAP draft that links back to it through the three
``GMS:source-bulletin-*`` parameters (see ``validation.py``).

Import rule: this module imports no ``wxproducts`` code. It reads the saved
alert through ``src/alert_sources.py``; ``wxproducts`` reads CAP warnings
through ``src/advisory_sources.py``.

The wording below (event names, certainty from likelihood, severity from the
colour) is a first draft. GMS owns warning wording policy and must sign it off.
The green alert is not changed: it stays in force until a forecaster withdraws it.
"""

import re
import uuid
from collections.abc import Sequence
from datetime import UTC, datetime

from sqlalchemy import String, cast, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from src import alert_sources
from src.alert_sources import SavedAlert
from src.auth.models import User
from src.auth.policy import require_permission
from src.baseline import product_access
from src.cap import service
from src.cap.levels import OVERRIDE_REASON, level_parameters
from src.cap.models import (
    CapAlert,
    CapCertainty,
    CapInfo,
    CapLifecycleState,
    CapUrgency,
)
from src.cap.schemas import (
    CapAlertCreate,
    CapEscalationCreate,
    CapEscalationLookup,
    CapEscalationPublic,
    CapEscalationSource,
    CapInfoCreate,
    CapNameValue,
)
from src.cap.transitions import OPEN_STATES
from src.exceptions import AppValidationError, AuthorizationError
from src.hazard_library import matrix as library_matrix
from src.hazard_library.cap_codes import CapCategory
from src.hazard_library.levels import GmsColour, GmsProduct, severity_for
from src.utils import risk_matrix as ibf
from src.utils.timezones import GRENADA

SOURCE_KIND = "GMS:source-bulletin-kind"
SOURCE_ID = "GMS:source-bulletin-id"
SOURCE_REVISION = "GMS:source-bulletin-revision"
# How the colour relates to the impact-based matrix (src/utils/risk_matrix.py).
SUGGESTED_COLOUR = "GMS:suggested-colour"
IBF_LIBRARY = "GMS:ibf-library"
LIKELIHOOD_PARAMETER = "GMS:likelihood"
IMPACT_PARAMETER = "GMS:impact"
MIN_OVERRIDE_REASON = 10
# A raise is refused while one of these warnings from the same GMS alert exists:
# an open draft (not yet published) or a warning in force. An ended warning
# (expired or cancelled) does not block a new one. The desk hides Raise to
# warning in the same cases (apps/web/cap/src/app/desk/escalations).
RAISE_BLOCKING_STATES: frozenset[CapLifecycleState] = OPEN_STATES | {
    CapLifecycleState.PUBLISHED
}

# Hazard alert kinds only; forecasts and the outlook are never raised.
EVENTS = {
    "cyclone": "Tropical cyclone",
    "marine": "Marine hazard",
    "flood": "Flood",
    "thunderstorm": "Thunderstorm",
    "wind": "Wind",
    "heat": "Heat",
    "dust": "Dust haze",
    "coastal": "Coastal hazard",
    "tsunami": "Tsunami",
}
CATEGORY_OVERRIDES = {"tsunami": CapCategory.GEO}
# Reverse of the forecast import mapping; "Observed" is never inferred.
CERTAINTY_FROM_LIKELIHOOD = {
    "High": CapCertainty.LIKELY,
    "Medium": CapCertainty.LIKELY,
    "Low": CapCertainty.POSSIBLE,
    "Very low": CapCertainty.UNLIKELY,
}
SENDER_NAME = "Grenada Meteorological Service"


def _clip(text: str, limit: int) -> str:
    text = text.strip()
    return text if len(text) <= limit else f"{text[: limit - 1]}…"


def _utc(value: str) -> datetime | None:
    try:
        if not re.fullmatch(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}", value):
            return None
        return datetime.fromisoformat(value).replace(tzinfo=GRENADA).astimezone(UTC)
    except ValueError:
        return None


def draft_from_revision(
    source: SavedAlert,
    colour: GmsColour,
    *,
    kind: str,
    extra_parameters: Sequence[CapNameValue] = (),
) -> CapAlertCreate:
    """Pure: a CAP draft pre-filled from one saved GMS alert revision."""
    values = source.values
    event = EVENTS[kind]
    onset = _utc(values.get("validFrom", ""))
    expires = _utc(values.get("validTo", ""))
    if onset and expires and expires <= onset:
        expires = None
    synopsis = values.get("synopsis", "").strip()
    impacts = values.get("impacts", "").strip()
    description = "\n\n".join(
        part
        for part in (synopsis, f"Expected impacts: {impacts}" if impacts else "")
        if part
    )
    info = CapInfoCreate(
        categories=[CATEGORY_OVERRIDES.get(kind, CapCategory.MET)],
        event=event,
        urgency=CapUrgency.EXPECTED,
        severity=severity_for(colour),
        certainty=CERTAINTY_FROM_LIKELIHOOD.get(
            values.get("likelihood", ""), CapCertainty.LIKELY
        ),
        onset=onset,
        expires=expires,
        sender_name=SENDER_NAME,
        headline=_clip(f"{colour.value.capitalize()} warning: {event}", 255),
        description=_clip(description or f"{event} warning", 4000),
        instruction=_clip(values.get("response", ""), 4000) or None,
        parameters=[
            *level_parameters(GmsProduct.WARNING, colour),
            CapNameValue(value_name=SOURCE_KIND, value=kind),
            CapNameValue(value_name=SOURCE_ID, value=str(source.product_id)),
            CapNameValue(value_name=SOURCE_REVISION, value=str(source.revision)),
            *extra_parameters,
        ],
    )
    return CapAlertCreate(
        source=_clip(f"GMS {event} alert, revision {source.revision}", 255),
        info=[info],
    )


async def find_linked_alert(
    session: AsyncSession,
    product_id: uuid.UUID,
    states: frozenset[CapLifecycleState] = OPEN_STATES,
) -> tuple[uuid.UUID, CapLifecycleState] | None:
    """The newest CAP alert in ``states`` linked to this product."""
    rows = await session.execute(
        select(CapAlert.id, CapAlert.lifecycle_state, CapInfo.parameters)
        .join(CapInfo, CapInfo.alert_id == CapAlert.id)
        .where(
            CapAlert.lifecycle_state.in_(states),
            cast(CapInfo.parameters, String).contains(str(product_id)),
        )
        .order_by(CapAlert.created_at.desc())
    )
    for alert_id, state, parameters in rows:
        if any(
            item.get("value_name") == SOURCE_ID and item.get("value") == str(product_id)
            for item in parameters or []
        ):
            return uuid.UUID(str(alert_id)), state
    return None


async def lookup(
    session: AsyncSession, current_user: User, product_id: uuid.UUID
) -> CapEscalationLookup:
    """Which warning (if any) was raised from this GMS alert; for the desk note."""
    require_permission(current_user=current_user, permission_key="cap.alert.read")
    found = await find_linked_alert(session, product_id, RAISE_BLOCKING_STATES)
    if found is None:
        return CapEscalationLookup(alert_id=None, lifecycle_state=None)
    return CapEscalationLookup(alert_id=found[0], lifecycle_state=found[1])


async def _matrix_parameters(
    session: AsyncSession,
    source: SavedAlert,
    *,
    kind: str,
    requested: GmsColour,
    reason: str,
) -> list[CapNameValue]:
    """How the requested colour relates to the matrix, as CAP parameters.

    A colour that differs from the matrix's suggestion needs a reason; an alert
    saved without a valid likelihood and impact has no suggestion and needs none.
    """
    values = source.values
    likelihood, impact = (
        values.get("likelihood", "").strip(),
        values.get("impact", "").strip(),
    )
    if likelihood not in ibf.LIKELIHOODS or impact not in ibf.IMPACTS:
        return []
    library = await library_matrix.latest_approved(session, kind)
    definition = library[1] if library else None
    suggested = library_matrix.colour_for_kind(definition, likelihood, impact)
    parameters = [
        CapNameValue(value_name=LIKELIHOOD_PARAMETER, value=likelihood),
        CapNameValue(value_name=IMPACT_PARAMETER, value=impact),
        CapNameValue(value_name=SUGGESTED_COLOUR, value=suggested),
    ]
    if library is not None:
        parameters.append(
            CapNameValue(
                value_name=IBF_LIBRARY, value=f"{library[0].key}:v{library[0].version}"
            )
        )
    if suggested != requested.value:
        if len(reason.strip()) < MIN_OVERRIDE_REASON:
            raise AppValidationError(
                f"The matrix suggests {suggested} for {likelihood.lower()} likelihood "
                f"and {impact.lower()} impact. To raise a {requested.value} warning, "
                f"give the reason (at least {MIN_OVERRIDE_REASON} characters)."
            )
        parameters.append(CapNameValue(value_name=OVERRIDE_REASON, value=reason))
    return parameters


async def escalate(
    *,
    cap_session: AsyncSession,
    weather_session: AsyncSession,
    current_user: User,
    body: CapEscalationCreate,
) -> CapEscalationPublic:
    """Create (or return) the CAP draft for a saved GMS alert revision."""
    require_permission(current_user=current_user, permission_key="cap.alert.escalate")
    allowed = await product_access.allowed_kinds(cap_session, current_user)
    source = await alert_sources.saved_alert(
        weather_session, body.product_id, body.revision
    )
    kind = source.kind
    if kind not in EVENTS:
        raise AppValidationError("Only hazard alerts can be raised to a warning")
    if kind not in allowed:
        raise AuthorizationError(
            "Your account is not authorized to author this kind of GMS product."
        )
    public_source = CapEscalationSource(
        product_id=body.product_id, revision=body.revision, kind=kind
    )
    # Serialise raises of one product so two clicks cannot make two drafts.
    await cap_session.execute(
        text("SELECT pg_advisory_xact_lock(hashtextextended(:key, 0))"),
        {"key": f"cap-escalation:{body.product_id}"},
    )
    existing = await find_linked_alert(
        cap_session, body.product_id, RAISE_BLOCKING_STATES
    )
    if existing is not None:
        return CapEscalationPublic(
            alert_id=existing[0], created=False, source=public_source
        )
    requested = GmsColour(body.awareness_level)
    parameters = await _matrix_parameters(
        cap_session,
        source,
        kind=kind,
        requested=requested,
        reason=(body.override_reason or "").strip(),
    )
    created = await service.create_alert(
        session=cap_session,
        current_user=current_user,
        payload=draft_from_revision(
            source, requested, kind=kind, extra_parameters=parameters
        ),
        permission_key="cap.alert.escalate",
    )
    return CapEscalationPublic(alert_id=created.id, created=True, source=public_source)
