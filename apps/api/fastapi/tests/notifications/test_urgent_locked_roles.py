"""Urgent events: default roles are locked and always told (#4253)."""

from src.notifications import events
from src.notifications import service as notification_service
from src.notifications.events import EventDef
from src.notifications.models import NotificationSetting


def _event(*, urgent: bool) -> EventDef:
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
    )


def _row(roles: list[str]) -> NotificationSetting:
    return NotificationSetting(
        organisation_id="gaa",
        event_key="test.locked_roles",
        enabled=True,
        email_enabled=True,
        recipient_roles=roles,
    )


def test_urgent_event_keeps_default_roles_whatever_was_saved() -> None:
    public = notification_service._setting_public(
        _event(urgent=True), _row(["duty-forecaster"])
    )
    assert public.urgent is True
    assert public.default_roles == ["cap-admin", "management"]
    assert public.recipient_roles == ["cap-admin", "duty-forecaster", "management"]


def test_urgent_event_with_roles_removed_still_lists_defaults() -> None:
    public = notification_service._setting_public(_event(urgent=True), _row([]))
    assert public.recipient_roles == ["cap-admin", "management"]


def test_non_urgent_event_roles_stay_editable() -> None:
    public = notification_service._setting_public(_event(urgent=False), _row([]))
    assert public.urgent is False
    assert public.recipient_roles == []
    assert public.default_roles == ["cap-admin", "management"]
