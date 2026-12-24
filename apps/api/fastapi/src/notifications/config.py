"""Notification settings. Decoupled from global Settings (fastapi-best-practices)."""

from pydantic_settings import BaseSettings, SettingsConfigDict

from src import recipients


class NotificationConfig(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=".env.local",
        env_ignore_empty=True,
        extra="ignore",
    )

    # Production notification domains. The test list is checked at delivery
    # so a blocked reminder still gets a delivery record.
    NOTIFICATIONS_EMAIL_ALLOWED_DOMAINS: str = ""
    # Base URL of the staff portal; email links are this plus the in-app path.
    NOTIFICATIONS_WEB_BASE_URL: str = "http://localhost:3001"
    # Organisation whose notification settings and role grants choose who hears
    # GMS staff events (src/notifications/gms.py).
    NOTIFICATIONS_GMS_ORGANISATION_ID: str = "gaa"
    NOTIFICATIONS_BATCH_SIZE: int = 50
    # With the pauses of ``retry.ORDINARY`` this is about twelve hours. Keep the whole
    # time under a day (see that module).
    NOTIFICATIONS_MAX_ATTEMPTS: int = 11

    @property
    def allowed_domains(self) -> frozenset[str]:
        if recipients.uses_test_list():
            return frozenset()
        return frozenset(
            domain.strip().lower().lstrip("@")
            for domain in self.NOTIFICATIONS_EMAIL_ALLOWED_DOMAINS.split(",")
            if domain.strip()
        )

    def email_allowed(self, email: str) -> bool:
        domains = self.allowed_domains
        if not domains:
            return True
        return email.rsplit("@", 1)[-1].lower() in domains


notification_settings = NotificationConfig()
