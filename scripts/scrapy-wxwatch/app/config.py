from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, field
from pathlib import Path
from urllib.parse import urlsplit

LOOPBACK = {"localhost", "127.0.0.1", "::1"}


class StorageConfigurationError(ValueError):
    """Raised when object-storage settings are incomplete or invalid."""


def is_this_computer(url: str) -> bool:
    return urlsplit(url).hostname in LOOPBACK


def require_https(name: str, url: str) -> None:
    """A key only travels over HTTPS, except to this computer."""
    parts = urlsplit(url)
    if not parts.hostname or parts.username or parts.password:
        raise ValueError(f"{name} must be an HTTP(S) URL without credentials")
    if parts.scheme != "https" and not (
        parts.scheme == "http" and is_this_computer(url)
    ):
        raise ValueError(f"{name} must use HTTPS unless it is this computer")


def require_reachable_store(images_store: str, api_url: str) -> None:
    """The API lists what it is told, so it must be able to reach the pictures."""
    if images_store.startswith("s3://"):
        if images_store.removeprefix("s3://").partition("/")[2] != "wxwatch/":
            raise StorageConfigurationError("STORAGE_PREFIX must be wxwatch")
    elif not is_this_computer(api_url):
        raise ValueError(
            "the pictures would stay on this computer while WXWATCH_API_URL is"
            " another one. Set the STORAGE_* values"
        )


@dataclass(frozen=True, slots=True)
class ImageStorageConfig:
    """Validated storage settings exposed in Scrapy's native format."""

    images_store: str
    endpoint_url: str | None = None
    region: str | None = None
    access_key_id: str | None = field(default=None, repr=False)
    secret_access_key: str | None = field(default=None, repr=False)
    object_acl: str = "private"

    @classmethod
    def from_env(
        cls,
        environ: Mapping[str, str],
        *,
        default_local_store: Path | None = None,
    ) -> ImageStorageConfig:
        cloud_keys = (
            "STORAGE_ENDPOINT_URL",
            "STORAGE_BUCKET",
            "STORAGE_ACCESS_KEY_ID",
            "STORAGE_SECRET_ACCESS_KEY",
        )
        values = {key: environ.get(key, "").strip() for key in cloud_keys}
        configured_count = sum(bool(value) for value in values.values())

        if configured_count not in {0, len(cloud_keys)}:
            missing = ", ".join(key for key, value in values.items() if not value)
            raise StorageConfigurationError(
                f"Incomplete object-storage configuration; missing: {missing}"
            )

        if configured_count == 0:
            local_store = environ.get("IMAGES_STORE", "").strip()
            if not local_store:
                local_store = str(default_local_store or Path.cwd() / "data" / "images")
            return cls(images_store=local_store)

        try:
            require_https("STORAGE_ENDPOINT_URL", values["STORAGE_ENDPOINT_URL"])
        except ValueError as error:
            raise StorageConfigurationError(str(error)) from None

        prefix = environ.get("STORAGE_PREFIX", "wxwatch").strip().strip("/")
        prefix_path = f"{prefix}/" if prefix else ""
        object_acl = environ.get("STORAGE_OBJECT_ACL", "private").strip()
        if object_acl not in {"private", "public-read"}:
            raise StorageConfigurationError(
                "STORAGE_OBJECT_ACL must be 'private' or 'public-read'"
            )

        return cls(
            images_store=f"s3://{values['STORAGE_BUCKET']}/{prefix_path}",
            endpoint_url=values["STORAGE_ENDPOINT_URL"],
            region=environ.get("STORAGE_REGION", "us-east-1").strip() or "us-east-1",
            access_key_id=values["STORAGE_ACCESS_KEY_ID"],
            secret_access_key=values["STORAGE_SECRET_ACCESS_KEY"],
            object_acl=object_acl,
        )

    def as_scrapy_settings(self) -> dict[str, object]:
        """The settings for Scrapy. The keys are not among them (see ``app.storage``)."""
        settings: dict[str, object] = {"IMAGES_STORE": self.images_store}
        if self.endpoint_url is None:
            return settings

        settings.update(
            {
                "AWS_ENDPOINT_URL": self.endpoint_url,
                "AWS_REGION_NAME": self.region or "us-east-1",
                "MEDIA_STORAGES": {"s3": "app.storage.ArchiveS3Store"},
                "IMAGES_STORE_S3_ACL": self.object_acl,
            }
        )
        return settings
