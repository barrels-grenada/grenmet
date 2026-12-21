"""Start a CAP alert draft from an approved hazard profile version.

The profile definitions moved to ``src/hazard_library`` (#3002); this is the
only CAP side of them. ``cap`` reads a version through
``hazard_library.profiles.read_for_draft`` and never its table.
"""

import uuid

from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from src.cap import service
from src.cap.exceptions import CapStateError, CapValidationFailedError
from src.cap.levels import level_parameters, outlook_defaults
from src.cap.models import CapCertainty, CapUrgency
from src.cap.schemas import CapAlertCreate, CapAlertPublic, CapInfoCreate, CapNameValue
from src.hazard_library import profiles
from src.hazard_library.cap_codes import CapSeverity
from src.hazard_library.levels import GmsProduct, severity_for
from src.hazard_library.schemas import CapProfileDraftRequest


async def create_draft(
    session: AsyncSession,
    current_user: User,
    profile_id: uuid.UUID,
    payload: CapProfileDraftRequest,
) -> CapAlertPublic:
    profile = await profiles.read_for_draft(session, current_user, profile_id)
    if not profile.usable or profile.definition is None:
        raise CapStateError("Approve the profile before using it to start an alert.")
    definition = profile.definition
    subtype = next((s for s in definition.subtypes if s.name == payload.subtype), None)
    template = next((t for t in definition.templates if t.level == payload.level), None)
    if subtype is None or template is None:
        raise CapValidationFailedError(
            ["Choose a subtype and template from this profile version."]
        )
    product = GmsProduct(template.level)
    # The colour sets CAP severity; urgency and certainty stay for the
    # forecaster to assess, except an Outlook's CAP-conventional defaults.
    severity = severity_for(payload.colour) if payload.colour else CapSeverity.UNKNOWN
    urgency, certainty = (
        outlook_defaults()
        if product is GmsProduct.OUTLOOK
        else (CapUrgency.UNKNOWN, CapCertainty.UNKNOWN)
    )
    return await service.create_alert(
        session=session,
        current_user=current_user,
        payload=CapAlertCreate(
            info=[
                CapInfoCreate(
                    event=f"{subtype.name} {template.level}",
                    categories=subtype.categories,
                    headline=template.headline,
                    description=template.description,
                    instruction=template.instruction,
                    urgency=urgency,
                    severity=severity,
                    certainty=certainty,
                    sender_name=definition.issuing_authority,
                    contact=definition.contact,
                    parameters=[
                        CapNameValue(
                            value_name="GMS:hazard-profile",
                            value=f"{profile.key}:v{profile.version}",
                        ),
                        *level_parameters(product, payload.colour),
                    ],
                )
            ]
        ),
    )
