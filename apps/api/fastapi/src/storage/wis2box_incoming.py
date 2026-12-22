"""The wis2box incoming storage as a write target: settings and a bytes sink.

Settings use the same ``WIS2BOX_*`` names as eRegister's ``Wis2boxConfig`` so one
setting serves every product. Products add their own key prefix and key rules; this
module knows no product. eRegister still carries its own copy until it switches over.
"""

from __future__ import annotations

import os
import tempfile
from collections.abc import Callable
from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict

from src.storage.config import StorageConfig
from src.storage.service import StorageService

# (object key, bytes, content type) -> stored
Sink = Callable[[str, bytes, str], None]


class Wis2boxIncomingConfig(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=".env.local", env_ignore_empty=True, extra="ignore"
    )
    # Local drop directory (a bind mount of the wis2box incoming data), or ...
    WIS2BOX_INCOMING_DIR: str | None = None
    # ... the wis2box MinIO/S3 `wis2box-incoming` bucket.
    WIS2BOX_S3_ENDPOINT_URL: str | None = None
    WIS2BOX_S3_BUCKET: str = "wis2box-incoming"
    WIS2BOX_S3_ACCESS_KEY_ID: str | None = None
    WIS2BOX_S3_SECRET_ACCESS_KEY: str | None = None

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


wis2box_incoming_config = Wis2boxIncomingConfig()


def directory_sink(config: Wis2boxIncomingConfig) -> Sink:
    def put(key: str, content: bytes, content_type: str) -> None:
        _ = content_type  # a file has no content type
        root = Path(config.WIS2BOX_INCOMING_DIR or "")
        target = (root / key).resolve()
        if root.resolve() not in target.parents:
            raise ValueError("Object key escapes the incoming directory")
        target.parent.mkdir(parents=True, exist_ok=True)
        # Write then rename so wis2box never reads a half-written file.
        handle, temporary = tempfile.mkstemp(dir=target.parent, suffix=".part")
        try:
            with os.fdopen(handle, "wb") as stream:
                stream.write(content)
            Path(temporary).replace(target)
        except BaseException:
            Path(temporary).unlink(missing_ok=True)
            raise

    return put


def s3_sink(config: Wis2boxIncomingConfig) -> Sink:
    # ``StorageService.put_object`` also records a failure against the platform
    # ``storage`` provider (src/storage/service.py), so a wis2box outage shows there
    # too until the service can take a provider name; that change belongs with
    # eRegister's switch-over.
    service = StorageService(
        StorageConfig(
            STORAGE_ENDPOINT_URL=config.WIS2BOX_S3_ENDPOINT_URL,
            STORAGE_BUCKET=config.WIS2BOX_S3_BUCKET,
            STORAGE_ACCESS_KEY_ID=config.WIS2BOX_S3_ACCESS_KEY_ID,
            STORAGE_SECRET_ACCESS_KEY=config.WIS2BOX_S3_SECRET_ACCESS_KEY,
        )
    )

    def put(key: str, content: bytes, content_type: str) -> None:
        service.put_object(key, content, content_type=content_type)

    return put


def default_sink(config: Wis2boxIncomingConfig) -> Sink | None:
    kind = config.sink
    if kind == "dir":
        return directory_sink(config)
    if kind == "s3":
        return s3_sink(config)
    return None
