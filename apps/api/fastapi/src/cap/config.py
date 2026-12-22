"""CAP-domain settings (decoupled from global Settings).

XML signing is config-gated: when both cert and key are absent, signing is a no-op
(graceful, mirroring the original capcomposer behaviour).
"""

from pydantic_settings import BaseSettings, SettingsConfigDict


class CapConfig(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=".env.local",
        env_ignore_empty=True,
        extra="ignore",
    )

    # PEM contents (preferred for secrets managers) OR a file path. When unset,
    # CAP XML is published unsigned.
    CAP_SIGNING_CERT: str | None = None
    CAP_SIGNING_KEY: str | None = None
    # Human-readable reference recorded on signed snapshots (e.g. key id / alias).
    CAP_SIGNING_KEY_REF: str = "cap-signing-key"

    @property
    def signing_enabled(self) -> bool:
        return bool(self.CAP_SIGNING_CERT and self.CAP_SIGNING_KEY)


cap_config = CapConfig()


class Wis2boxCapConfig(BaseSettings):
    """Where the CAP hand-off to wis2box writes (names shared with eRegister's ``WIS2BOX_*``).

    The storage names and the dir/s3/none rule match ``eregister.config.Wis2boxConfig``
    so one wis2box storage setting serves both products (a test keeps them in step).
    """

    model_config = SettingsConfigDict(
        env_file=".env.local", env_ignore_empty=True, extra="ignore"
    )
    WIS2BOX_INCOMING_DIR: str | None = None
    WIS2BOX_S3_ENDPOINT_URL: str | None = None
    WIS2BOX_S3_BUCKET: str = "wis2box-incoming"
    WIS2BOX_S3_ACCESS_KEY_ID: str | None = None
    WIS2BOX_S3_SECRET_ACCESS_KEY: str | None = None
    # Must equal the wis2box CAP dataset topic exactly (object key prefix).
    # Unset: the hand-off is off.
    WIS2BOX_CAP_TOPIC_HIERARCHY: str | None = None

    @property
    def sink(self) -> str | None:
        """Return "dir", "s3" or None when no wis2box storage is configured."""
        if self.WIS2BOX_INCOMING_DIR:
            return "dir"
        if (
            self.WIS2BOX_S3_ENDPOINT_URL
            and self.WIS2BOX_S3_ACCESS_KEY_ID
            and self.WIS2BOX_S3_SECRET_ACCESS_KEY
        ):
            return "s3"
        return None


wis2box_cap_config = Wis2boxCapConfig()
