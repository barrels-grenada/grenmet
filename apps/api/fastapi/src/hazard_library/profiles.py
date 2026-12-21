"""Append-only hazard profile definitions; approval never issues an alert.

Moved from ``cap`` (#3002). Starting an alert from a version stays in
``cap/profile_draft.py``, which reads it through ``read_for_draft``.
"""

import uuid
from typing import NamedTuple

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from src.auth.policy import require_permission
from src.exceptions import AuthorizationError, NotFoundError
from src.hazard_library import transitions
from src.hazard_library.exceptions import (
    ProfileStateError,
    ProfileValidationFailedError,
)
from src.hazard_library.models import CapHazardProfile
from src.hazard_library.schemas import (
    CapProfileDefinition,
    CapProfilePublic,
    CapProfileSave,
    CapProfileSubtype,
)
from src.utils import risk_matrix as ibf
from src.utils.datetime import utc_now


def matrix_content_errors(subtype: CapProfileSubtype) -> list[str]:
    """A subtype that uses the impact-based matrix must describe every level and colour."""
    if not (subtype.impact_levels or subtype.colour_responses or subtype.cell_texts):
        return []
    errors = []
    described = {
        level.impact
        for level in subtype.impact_levels
        if any(item.strip() for item in level.impacts)
    }
    missing = [name for name in ibf.IMPACTS if name not in described]
    if missing:
        errors.append(
            f"{subtype.name}: describe the impacts for {', '.join(missing)} impact."
        )
    answered = {r.colour.value for r in subtype.colour_responses if r.response.strip()}
    missing = [name for name in ibf.COLOURS if name not in answered]
    if missing:
        errors.append(f"{subtype.name}: write the response for {', '.join(missing)}.")
    return errors


def approval_errors(definition: CapProfileDefinition) -> list[str]:
    errors = []
    if (
        not definition.issuing_authority.strip()
        or not definition.reviewing_authority.strip()
    ):
        errors.append("Set the issuing and reviewing authorities.")
    if not definition.channels:
        errors.append("Select the intended distribution channels.")
    for subtype in definition.subtypes:
        if not subtype.rules:
            errors.append(f"{subtype.name}: add at least one assessment rule.")
        for template in definition.templates:
            if not any(rule.level == template.level for rule in subtype.rules):
                errors.append(f"{subtype.name}: add a rule for {template.level}.")
        for rule in subtype.rules:
            if not all(
                value.strip() for value in [rule.metric, rule.area, rule.evidence]
            ):
                errors.append(
                    f"{subtype.name}: rules need a metric, area and evidence source."
                )
            if rule.operator != "observed" and (
                rule.threshold is None
                or not rule.unit.strip()
                or rule.duration_minutes is None
            ):
                errors.append(
                    f"{subtype.name}: numeric rules need a threshold, unit and duration."
                )
        errors.extend(matrix_content_errors(subtype))
        for label, values in [
            ("impacts", subtype.impacts),
            ("responses", subtype.responses),
            ("affected groups", subtype.affected_groups),
        ]:
            if not values or not all(value.strip() for value in values):
                errors.append(f"{subtype.name}: set {label}.")
    if not definition.templates:
        errors.append("Add at least one message template.")
    for template in definition.templates:
        if not all(
            value.strip()
            for value in [template.headline, template.description, template.instruction]
        ):
            errors.append(
                f"{template.level}: complete the headline, description and instruction."
            )
    return list(dict.fromkeys(errors))


def public(row: CapHazardProfile) -> CapProfilePublic:
    definition = CapProfileDefinition.model_validate(row.definition)
    row_data = {
        key: value for key, value in vars(row).items() if not key.startswith("_")
    }
    return CapProfilePublic.model_validate(
        {
            **row_data,
            "definition": definition,
            "approval_errors": approval_errors(definition),
        }
    )


async def list_versions(
    session: AsyncSession, current_user: User
) -> list[CapProfilePublic]:
    require_permission(current_user=current_user, permission_key="cap.alert.read")
    result = await session.execute(
        select(CapHazardProfile).order_by(
            CapHazardProfile.key, CapHazardProfile.version.desc()
        )
    )
    return [public(row) for row in result.scalars()]


async def save_version(
    session: AsyncSession, current_user: User, key: str, payload: CapProfileSave
) -> CapProfilePublic:
    require_permission(current_user=current_user, permission_key="cap.library.manage")
    result = await session.execute(
        select(CapHazardProfile)
        .where(CapHazardProfile.key == key)
        .order_by(CapHazardProfile.version.desc())
        .limit(1)
        .with_for_update()
    )
    latest = result.scalars().first()
    if payload.base_version != (latest.version if latest else 0):
        raise ProfileStateError(
            "This profile changed. Reload before saving a new version."
        )
    row = CapHazardProfile(
        key=key,
        version=payload.base_version + 1,
        definition=payload.definition.model_dump(mode="json"),
        created_by=current_user.id,
    )
    session.add(row)
    try:
        await session.commit()
    except IntegrityError as exc:
        await session.rollback()
        raise ProfileStateError(
            "A profile version was saved concurrently. Reload and retry."
        ) from exc
    await session.refresh(row)
    return public(row)


async def get_row(session: AsyncSession, profile_id: uuid.UUID) -> CapHazardProfile:
    result = await session.execute(
        select(CapHazardProfile)
        .where(CapHazardProfile.id == profile_id)
        .with_for_update()
    )
    row = result.scalars().first()
    if row is None:
        raise NotFoundError("Hazard profile not found")
    return row


async def approve(
    session: AsyncSession, current_user: User, profile_id: uuid.UUID
) -> CapProfilePublic:
    require_permission(current_user=current_user, permission_key="cap.library.approve")
    row = await get_row(session, profile_id)
    transitions.require_profile_move(row.state, "approve")
    if row.created_by == current_user.id:
        raise AuthorizationError(
            "A different authorised reviewer must approve this profile."
        )
    errors = approval_errors(CapProfileDefinition.model_validate(row.definition))
    if errors:
        raise ProfileValidationFailedError(errors)
    transitions.approve_profile(row)
    row.approved_by = current_user.id
    row.approved_at = utc_now()
    session.add(row)
    await session.commit()
    await session.refresh(row)
    return public(row)


class ProfileForDraft(NamedTuple):
    """What the CAP desk needs from one profile version to start an alert."""

    key: str
    version: int
    # None until the version is usable: an unapproved version is not validated, so
    # a stored definition that no longer fits the schema still gets the 409.
    definition: CapProfileDefinition | None
    usable: bool


async def read_for_draft(
    session: AsyncSession, current_user: User, profile_id: uuid.UUID
) -> ProfileForDraft:
    """One profile version for ``cap`` to draft an alert from; locks the row as before.

    ``usable`` is False until a reviewer approves the version, and ``definition`` is then None. The caller refuses
    the draft with its own error; this module never reads CAP alerts.
    """
    require_permission(current_user=current_user, permission_key="cap.alert.create")
    row = await get_row(session, profile_id)
    usable = transitions.profile_is_usable(row.state)
    return ProfileForDraft(
        key=row.key,
        version=row.version,
        definition=CapProfileDefinition.model_validate(row.definition)
        if usable
        else None,
        usable=usable,
    )
