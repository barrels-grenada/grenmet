"""Settings expose default roles; urgent and un-mutable email read as on (#4253)."""

from src.notifications import events
from src.notifications import service as notification_service
from src.notifications.events import EventDef
from src.notifications.models import NotificationSetting


def _event(*, urgent: bool, email_mutable: bool = True) -> EventDef:
    return EventDef(
        key="test.locked_roles",
        label="Locked roles",
        description="d",
        audience="tests",
        title="T",
        body="B",
        variables=(),
        receivers=events.EVERYONE,
        default_roles=("cap-admin", "management"),
        urgent=urgent,
        email_mutable=email_mutable,
    )


def _row(roles: list[str], *, email: bool = False) -> NotificationSetting:
    return NotificationSetting(
        organisation_id="gaa",
        event_key="test.locked_roles",
        enabled=True,
        email_enabled=email,
        recipient_roles=roles,
    )


def test_urgent_event_lists_default_roles_first_whatever_was_saved() -> None:
    public = notification_service._setting_public(
        _event(urgent=True), _row(["duty-forecaster"])
    )
    assert public.snoozable is False
    assert public.default_roles == ["cap-admin", "management"]
    assert public.recipient_roles == ["cap-admin", "management", "duty-forecaster"]


def test_non_urgent_event_roles_stay_editable() -> None:
    public = notification_service._setting_public(_event(urgent=False), _row([]))
    assert public.snoozable is True
    assert public.recipient_roles == []
    assert public.default_roles == ["cap-admin", "management"]


def test_urgent_and_unmutable_events_report_email_on() -> None:
    urgent = notification_service._setting_public(_event(urgent=True), _row([]))
    approval = notification_service._setting_public(
        _event(urgent=False, email_mutable=False), _row([])
    )
    ordinary = notification_service._setting_public(_event(urgent=False), _row([]))
    assert urgent.email_enabled is True
    assert approval.email_enabled is True
    assert ordinary.email_enabled is False
