"""Operations log change history, grouped under the organisation's history subject.

Readable by that organisation's admins and owners (the ``platform_organisation``
read check), who hold every opslog key, private entries included. Entry text is
kept on purpose: an edited entry must still show what it said before (ADR-0067
decision 4). Platform superusers may also read organisation history
(``src/organisations/audit.py``), so private entry text is visible to them there
although the opslog routes refuse them; this is the platform's support access,
not an opslog route. Comments are insert-only and tracked so their author and time are
on record.
"""

from src.audit import registry

from .models import (
    OpsLog,
    OpsLogCategory,
    OpsLogComment,
    OpsLogDailyReport,
    OpsLogDailyReportVersion,
    OpsLogEntry,
    OpsLogHandover,
    OpsLogProject,
    OpsLogProjectNote,
)

SUBJECT = "platform_organisation"


def register() -> None:
    registry.track(
        OpsLog,
        record_type="opslog_log",
        entity_type=SUBJECT,
        entity_id_attr="organisation_id",
        label="Operations log",
    )
    registry.track(
        OpsLogCategory,
        record_type="opslog_category",
        entity_type=SUBJECT,
        entity_id_attr="organisation_id",
        label="Operations log category",
    )
    registry.track(
        OpsLogEntry,
        record_type="opslog_entry",
        entity_type=SUBJECT,
        entity_id_attr="organisation_id",
        label="Operations log entry",
        # Free text about who does it; the entry's own text is kept.
        exclude=("follow_up_team",),
    )
    registry.track(
        OpsLogComment,
        record_type="opslog_comment",
        entity_type=SUBJECT,
        entity_id_attr="organisation_id",
        label="Operations log comment",
    )
    # The copied items are left out: the entries they copy are tracked above.
    registry.track(
        OpsLogHandover,
        record_type="opslog_handover",
        entity_type=SUBJECT,
        entity_id_attr="organisation_id",
        label="Operations log shift handover",
        exclude=("items", "counts"),
    )
    # What was written stays in the versions, which are never changed or removed.
    registry.track(
        OpsLogDailyReport,
        record_type="opslog_daily_report",
        entity_type=SUBJECT,
        entity_id_attr="organisation_id",
        label="Daily operations report",
        exclude=("staffing", "equipment", "works", "remark"),
    )
    registry.track(
        OpsLogDailyReportVersion,
        record_type="opslog_daily_report_version",
        entity_type=SUBJECT,
        entity_id_attr="organisation_id",
        label="Daily operations report version",
        exclude=("content", "reason"),
    )
    registry.track(
        OpsLogProject,
        record_type="opslog_project",
        entity_type=SUBJECT,
        entity_id_attr="organisation_id",
        label="Project in the daily report",
    )
    registry.track(
        OpsLogProjectNote,
        record_type="opslog_project_note",
        entity_type=SUBJECT,
        entity_id_attr="organisation_id",
        label="Weekly project note",
        exclude=("next_step", "risk"),
    )
