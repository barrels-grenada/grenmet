"""Notifications' part of "Download your data": what was shown to you, and your switches."""

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.personal_data import Person, Section, read_pages, utc_text
from src.notifications.models import Notification, NotificationPreference

NOTE = (
    "The words of a notice are not in this file, because they can be about other "
    "people. You can read them in the app."
)


async def about(session: AsyncSession, person: Person) -> list[Section]:
    notices = await read_pages(
        session,
        select(
            Notification.event_key,
            Notification.created_at,
            Notification.read_at,
        )
        .where(
            Notification.recipient_user_id == person.user_id,
            Notification.in_bell.is_(True),
        )
        .order_by(Notification.created_at, Notification.id),
    )
    switches = await read_pages(
        session,
        select(
            NotificationPreference.event_key,
            NotificationPreference.email_enabled,
            NotificationPreference.push_enabled,
            NotificationPreference.bell_enabled,
            NotificationPreference.updated_at,
        )
        .where(NotificationPreference.user_id == person.user_id)
        .order_by(NotificationPreference.event_key),
    )
    return [
        Section(
            "notifications",
            "Notifications shown to you in the bell",
            note=NOTE,
            rows=[
                {
                    "kind": r.event_key,
                    "sent_at": utc_text(r.created_at),
                    "read_at": utc_text(r.read_at),
                }
                for r in notices
            ],
        ),
        Section(
            "notification_settings",
            "Your notification settings",
            [
                {
                    "kind": r.event_key,
                    "email": r.email_enabled,
                    "push": r.push_enabled,
                    "bell": r.bell_enabled,
                    "changed_at": utc_text(r.updated_at),
                }
                for r in switches
            ],
        ),
    ]
