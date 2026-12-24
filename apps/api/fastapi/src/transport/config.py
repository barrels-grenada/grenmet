from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict


class TransportConfig(BaseSettings):
    model_config = SettingsConfigDict(
        env_prefix="TRANSPORT_",
        env_file=".env.local",
        extra="ignore",
        env_ignore_empty=True,
    )

    DATABASE_URL: str | None = None
    #: A run not started this long after its departure needs a call.
    LATE_START_MINUTES: int = Field(default=10, ge=1, le=120)
    #: How long a stop mark, a check-in or the end of a run can be taken back.
    UNDO_MINUTES: int = Field(default=5, ge=1, le=60)
    #: Remove riders and drivers from a run this many days after its service date,
    #: when switched on. The run itself stays.
    PEOPLE_RETENTION_DAYS: int = Field(default=90, ge=30, le=3650)
    PEOPLE_REMOVAL_ENABLED: bool = False
    #: The number the phone apps offer to call; unset shows none.
    OFFICE_PHONE: str | None = None


transport_settings = TransportConfig()
