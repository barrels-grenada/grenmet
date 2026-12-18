from pydantic import SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict


class EventsConfig(BaseSettings):
    model_config = SettingsConfigDict(
        env_prefix="EVENTS_",
        env_file=".env.local",
        extra="ignore",
        env_ignore_empty=True,
    )

    #: How long an unpaid paid-tier order holds its tickets before the sweeper
    #: cancels it and releases the stock (N4b).
    ORDER_HOLD_MINUTES: int = 30
    #: Refund policy for an organiser cancelling one paid order: refunded when the
    #: event starts at least this many hours away, kept inside the window. An
    #: event the organiser cancels is refunded in full.
    REFUND_CUTOFF_HOURS: int = 48
    #: Dedicated key for Scan jobs (ADR-0076 amendment 2, #4002). Each job's device
    #: key is derived from it; the application SECRET_KEY never reaches a device.
    #: Unset: creating a Scan job answers 503. Rotating it ends open jobs' keys.
    SCAN_SIGNING_KEY: SecretStr | None = None
    #: Where a grant link opens Scan.
    SCAN_APP_URL: str = "https://scan.barrels.gd"
    #: How long a single-use grant link works.
    SCAN_GRANT_MINUTES: int = 15


events_settings = EventsConfig()
