"""Accent selection at the shared staff notification renderer."""

import pytest

from src import email as email_module
from src.email_colour import CLIENT_ACCENT, DEFAULT_ACCENT
from src.email_config import email_settings
from src.notifications import dispatch, notices
from src.notifications.models import Notification
from src.organisations import service as organisations


@pytest.mark.parametrize(
    ("organisation_id", "event_key", "accent"),
    [
        (organisations.BARRELS_ORGANISATION_ID, notices.NOTICE, DEFAULT_ACCENT),
        ("gaa", notices.NOTICE, CLIENT_ACCENT),
        ("example-client", notices.NOTICE, CLIENT_ACCENT),
        (None, notices.NOTICE, CLIENT_ACCENT),
        ("gaa", "gms.warning_changed", CLIENT_ACCENT),
        (organisations.BARRELS_ORGANISATION_ID, "hr.leave_requested", CLIENT_ACCENT),
    ],
)
async def test_only_barrels_general_notices_use_the_barrels_accent(
    organisation_id: str | None,
    event_key: str,
    accent: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    received: dict[str, object] = {}

    async def render(template: str, props: dict[str, object]) -> email_module.EmailData:
        assert template == "notification"
        received.update(props)
        return email_module.EmailData(subject="Notice", html_content="<p>Notice</p>")

    monkeypatch.setattr(email_settings, "EMAIL_RENDER_URL", "http://render.test")
    monkeypatch.setattr(email_module, "render_remote", render)
    notification = Notification(
        organisation_id=organisation_id,
        event_key=event_key,
        title="Notice",
        body="Details",
    )

    assert await dispatch.render_email(notification) == ("Notice", "<p>Notice</p>")
    assert received["accent"] == accent
