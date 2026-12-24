"""Who reads what an inspection says. Needs the models only, so ``record_links`` can
load it at start."""

import uuid

from sqlalchemy import ColumnElement, not_, or_, select, true

from .models import Finding, Inspection, SubjectKind


def readable(*, viewer_id: uuid.UUID, sees_persons: bool) -> ColumnElement[bool]:
    """Findings of a person's work are read under the rule of the inspection's
    subject, or by who raised them. A condition on ``Finding``."""
    if sees_persons:
        return true()
    hidden = (
        select(Inspection.id)
        .where(
            Inspection.id == Finding.inspection_id,
            Inspection.subject_kind == SubjectKind.PERSON_WORK.value,
            Inspection.started_by != viewer_id,
        )
        .exists()
    )
    return or_(Finding.raised_by == viewer_id, not_(hidden))
