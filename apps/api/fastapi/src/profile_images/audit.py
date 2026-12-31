"""Profile photo history, read as part of the person's employee record.

The storage location is never copied into history. A photo has no organisation of its
own, so an entry names the person's employer while their employment is live (one
employment per person), or none.
"""

from sqlalchemy import Connection, select

from src.audit import registry
from src.auth.models import UserImage
from src.staff.models import EmploymentRecord, live_employment_clause
from src.utils.timezones import local_today


def _employer(connection: Connection, photo: UserImage) -> str | None:
    employer: str | None = connection.scalar(
        select(EmploymentRecord.organisation_id).where(
            EmploymentRecord.user_id == photo.user_id,
            live_employment_clause(local_today()),
        )
    )
    return employer


def register() -> None:
    registry.track(
        UserImage,
        record_type="profile_image",
        entity_type="employee",
        entity_id_attr="user_id",
        exclude=("object_key",),
        label="Profile photo",
        organisation_of=_employer,
    )
