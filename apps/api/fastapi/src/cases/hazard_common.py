"""Path ids and one converter shared by the hazard routers."""

import uuid
from typing import Annotated

from fastapi import Path

from . import hazard_controls
from .hazard_models import ControlStatus
from .hazard_schemas import HazardControlPublic
from .hazards import today

#: A hazard id as the service issues it: ``haz_`` and 16 hex characters.
HazardId = Annotated[
    str,
    Path(pattern=r"^haz_[0-9a-f]{16}$", max_length=20, description="A hazard id."),
]

#: A control id as the service issues it: ``hzk_`` and 16 hex characters.
ControlId = Annotated[
    str,
    Path(pattern=r"^hzk_[0-9a-f]{16}$", max_length=20, description="A control id."),
]


def public_control(
    row: hazard_controls.ControlRow, names: dict[uuid.UUID, str | None]
) -> HazardControlPublic:
    control = row.control
    return HazardControlPublic(
        id=control.id,
        hazard_id=control.hazard_id,
        description=control.description,
        owner_user_id=control.owner_user_id,
        owner_name=names.get(control.owner_user_id),
        next_check_date=control.next_check_date,
        taken_on=control.taken_on,
        taken_by=control.taken_by,
        check_overdue=(
            control.status == ControlStatus.IN_USE.value
            and control.next_check_date < today()
        ),
        status=ControlStatus(control.status),
        end_reason=control.end_reason,
        ended_at=control.ended_at,
        last_check_effective=row.last_check_effective,
        last_checked_at=row.last_checked_at,
        created_at=control.created_at,
        updated_at=control.updated_at,
    )
