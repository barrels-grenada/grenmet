"""S3-compatible object storage (DigitalOcean Spaces).

boto3 is synchronous. Presigned-URL generation is purely local (no network) and is
safe to call from async code directly. Network operations (``put_object``,
``delete_object``) must be wrapped in ``fastapi.concurrency.run_in_threadpool`` when
called from an async route.

Reused by user images (avatars) and CAP outputs (PDFs, static maps, social images).
"""

from __future__ import annotations

import logging
from typing import Any, cast

import boto3
from botocore.config import Config as BotoConfig
from botocore.exceptions import BotoCoreError, ClientError

from src import provider_health
from src.storage.config import StorageConfig, storage_settings

logger = logging.getLogger(__name__)
# Provider trouble only: transport errors and S3 error responses.
_STORAGE_ERRORS = (BotoCoreError, ClientError)


# Object storage calls run inline in requests that sit behind Cloudflare's 100 s
# limit (#3045). botocore's defaults (60 s connect, 60 s read, several attempts)
# let a dead or silent endpoint hold a request for minutes. The read limit is per
# socket read, so a slow but steady transfer is not cut.
STORAGE_CONNECT_TIMEOUT_SECONDS = 5
STORAGE_READ_TIMEOUT_SECONDS = 20
# Attempts in all, the first included.
STORAGE_MAX_ATTEMPTS = 3


class StorageNotConfiguredError(RuntimeError):
    """Raised when a storage operation is attempted without full configuration."""


class StorageService:
    def __init__(
        self, config: StorageConfig | None = None, *, provider: str = "storage"
    ) -> None:
        """``provider`` is the ``provider_health`` name its failures count under."""
        self._config = config or storage_settings
        self._provider = provider
        self._client: Any | None = None

    def _require_configured(self) -> None:
        if not self._config.enabled:
            raise StorageNotConfiguredError(
                "Object storage is not configured. Set STORAGE_ENDPOINT_URL, "
                "STORAGE_BUCKET, STORAGE_ACCESS_KEY_ID and STORAGE_SECRET_ACCESS_KEY."
            )

    @property
    def is_configured(self) -> bool:
        return self._config.enabled

    @property
    def bucket(self) -> str:
        self._require_configured()
        return cast(str, self._config.STORAGE_BUCKET)

    @property
    def client(self) -> Any:
        self._require_configured()
        if self._client is None:
            self._client = boto3.client(
                "s3",
                endpoint_url=self._config.STORAGE_ENDPOINT_URL,
                region_name=self._config.STORAGE_REGION,
                aws_access_key_id=self._config.STORAGE_ACCESS_KEY_ID,
                aws_secret_access_key=self._config.STORAGE_SECRET_ACCESS_KEY,
                config=BotoConfig(
                    signature_version="s3v4",
                    connect_timeout=STORAGE_CONNECT_TIMEOUT_SECONDS,
                    read_timeout=STORAGE_READ_TIMEOUT_SECONDS,
                    retries={
                        "total_max_attempts": STORAGE_MAX_ATTEMPTS,
                        "mode": "standard",
                    },
                ),
            )
        return self._client

    def _expiry(self, expires_in: int | None) -> int:
        return expires_in or self._config.STORAGE_PRESIGN_EXPIRY_SECONDS

    def presigned_upload_url(
        self,
        key: str,
        *,
        content_type: str | None = None,
        content_length: int | None = None,
        expires_in: int | None = None,
    ) -> str:
        """Presigned PUT URL for a client to upload directly to storage (local signing).

        With ``content_length`` the signature covers the header, so storage
        rejects a body of any other size.
        """
        params: dict[str, Any] = {"Bucket": self.bucket, "Key": key}
        if content_type:
            params["ContentType"] = content_type
        if content_length is not None:
            params["ContentLength"] = content_length
        return cast(
            str,
            self.client.generate_presigned_url(
                "put_object", Params=params, ExpiresIn=self._expiry(expires_in)
            ),
        )

    def presigned_download_url(
        self,
        key: str,
        *,
        expires_in: int | None = None,
        filename: str | None = None,
        content_type: str | None = None,
        content_disposition: str | None = None,
    ) -> str:
        """Presigned GET URL for a client to download a private object (local signing).

        ``filename`` makes the browser save the file under that name, and
        ``content_type`` overrides the stored type; both are part of the signature.
        ``content_disposition`` is a complete, already encoded header value (for
        example from ``utils.filenames.content_disposition``) and wins over
        ``filename``."""
        params: dict[str, Any] = {"Bucket": self.bucket, "Key": key}
        if content_disposition:
            params["ResponseContentDisposition"] = content_disposition
        elif filename:
            safe = "".join(
                ch for ch in filename if ch.isprintable() and ch not in '"\\;'
            )
            params["ResponseContentDisposition"] = f'attachment; filename="{safe}"'
        if content_type:
            params["ResponseContentType"] = content_type
        return cast(
            str,
            self.client.generate_presigned_url(
                "get_object",
                Params=params,
                ExpiresIn=self._expiry(expires_in),
            ),
        )

    def public_url(self, key: str) -> str:
        """Stable public URL for an object (CDN base if configured, else endpoint/bucket)."""
        self._require_configured()
        base = self._config.STORAGE_PUBLIC_BASE_URL or (
            f"{self._config.STORAGE_ENDPOINT_URL}/{self.bucket}"
        )
        return f"{base.rstrip('/')}/{key.lstrip('/')}"

    def put_object(
        self, key: str, data: bytes, *, content_type: str | None = None
    ) -> None:
        """Upload bytes (network I/O — wrap in run_in_threadpool from async code)."""
        extra: dict[str, Any] = {}
        if content_type:
            extra["ContentType"] = content_type
        with provider_health.watch(self._provider, "put", errors=_STORAGE_ERRORS):
            self.client.put_object(Bucket=self.bucket, Key=key, Body=data, **extra)
        logger.info("Stored object", extra={"key": key})

    def get_object(self, key: str) -> bytes | None:
        """Object bytes, or None when absent (network I/O — wrap in run_in_threadpool).

        An absent object is an answer, not a fault of the provider: it is not counted
        as a failure in the provider health record."""
        with provider_health.watch(self._provider, "get", errors=_STORAGE_ERRORS):
            try:
                response = self.client.get_object(Bucket=self.bucket, Key=key)
            except ClientError as exc:
                if _is_absent(exc):
                    return None
                raise
            return cast(bytes, response["Body"].read())

    def head_object(self, key: str) -> dict[str, Any] | None:
        """Object metadata, or None when absent (network I/O — use run_in_threadpool)."""
        try:
            return cast(
                dict[str, Any],
                self.client.head_object(Bucket=self.bucket, Key=key),
            )
        except ClientError as exc:
            if _is_absent(exc):
                return None
            raise

    def delete_object(self, key: str) -> None:
        """Delete an object (network I/O — wrap in run_in_threadpool from async code)."""
        with provider_health.watch(self._provider, "delete", errors=_STORAGE_ERRORS):
            self.client.delete_object(Bucket=self.bucket, Key=key)
        logger.info("Deleted object", extra={"key": key})


def _is_absent(exc: ClientError) -> bool:
    """The store says the key is not there (the same codes for HEAD and GET)."""
    return exc.response.get("Error", {}).get("Code") in {"404", "NoSuchKey", "NotFound"}


storage_service = StorageService()
