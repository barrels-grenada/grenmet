"""Storage service tests — config gating + local presigned-URL signing (no network)."""

from typing import Any

import pytest
from botocore.exceptions import ClientError

from src.storage.config import StorageConfig
from src.storage.service import StorageNotConfiguredError, StorageService


def _configured() -> StorageService:
    return StorageService(
        StorageConfig(
            STORAGE_ENDPOINT_URL="https://nyc3.digitaloceanspaces.com",
            STORAGE_REGION="nyc3",
            STORAGE_BUCKET="test-space",
            STORAGE_ACCESS_KEY_ID="AKIATESTKEY",
            STORAGE_SECRET_ACCESS_KEY="secretdummy",
            STORAGE_PUBLIC_BASE_URL="https://test-space.nyc3.cdn.digitaloceanspaces.com",
        )
    )


def test_disabled_when_unconfigured() -> None:
    cfg = StorageConfig(
        STORAGE_ENDPOINT_URL=None,
        STORAGE_BUCKET=None,
        STORAGE_ACCESS_KEY_ID=None,
        STORAGE_SECRET_ACCESS_KEY=None,
    )
    assert cfg.enabled is False


def test_operations_raise_when_unconfigured() -> None:
    service = StorageService(
        StorageConfig(
            STORAGE_ENDPOINT_URL=None,
            STORAGE_BUCKET=None,
            STORAGE_ACCESS_KEY_ID=None,
            STORAGE_SECRET_ACCESS_KEY=None,
        )
    )
    with pytest.raises(StorageNotConfiguredError):
        service.presigned_upload_url("avatars/u1.png")


def test_presigned_upload_url_signs_locally() -> None:
    service = _configured()
    url = service.presigned_upload_url("avatars/u1.png", content_type="image/png")
    assert url.startswith("https://")
    assert "avatars/u1.png" in url
    assert "test-space" in url
    assert "X-Amz-Signature" in url


def test_presigned_download_url_signs_locally() -> None:
    service = _configured()
    url = service.presigned_download_url("cap/alert-123.pdf")
    assert "cap/alert-123.pdf" in url
    assert "X-Amz-Signature" in url


def test_a_download_filename_cannot_inject_a_header() -> None:
    from urllib.parse import parse_qs, urlparse

    url = _configured().presigned_download_url(
        "x/y.csv", filename='a"b;c\r\nSet-Cookie: x=1.csv'
    )
    disposition = parse_qs(urlparse(url).query)["response-content-disposition"][0]
    assert disposition == 'attachment; filename="abcSet-Cookie: x=1.csv"'


def test_download_can_sign_a_complete_content_disposition() -> None:
    from urllib.parse import parse_qs, urlparse

    header = "attachment; filename=\"a.pdf\"; filename*=UTF-8''a.pdf"
    url = _configured().presigned_download_url(
        "x/y.pdf", filename="ignored.pdf", content_disposition=header
    )
    query = parse_qs(urlparse(url).query)
    assert query["response-content-disposition"] == [header]


def test_public_url_uses_cdn_base() -> None:
    service = _configured()
    assert service.public_url("avatars/u1.png") == (
        "https://test-space.nyc3.cdn.digitaloceanspaces.com/avatars/u1.png"
    )


def test_public_url_falls_back_to_endpoint() -> None:
    service = StorageService(
        StorageConfig(
            STORAGE_ENDPOINT_URL="https://nyc3.digitaloceanspaces.com",
            STORAGE_BUCKET="test-space",
            STORAGE_ACCESS_KEY_ID="x",
            STORAGE_SECRET_ACCESS_KEY="y",
            STORAGE_PUBLIC_BASE_URL=None,
        )
    )
    assert service.public_url("k.txt") == (
        "https://nyc3.digitaloceanspaces.com/test-space/k.txt"
    )


def test_the_client_limits_connecting_waiting_and_attempts() -> None:
    """botocore's defaults (60 s connect and read, more attempts) let a dead or
    silent storage endpoint hold an inline request past Cloudflare's 100 s limit
    (#3045). These limit each connect, each wait for data, and the attempts; a
    steady trickle of data is not cut (read_timeout is per socket read)."""
    config = _configured().client.meta.config
    assert config.connect_timeout == 5
    assert config.read_timeout == 20
    assert config.retries["mode"] == "standard"
    # botocore's "max_attempts" counts retries only; the total includes the first try.
    assert config.retries["total_max_attempts"] == 3


class _Raising:
    def __init__(self, code: str) -> None:
        self.code = code

    def get_object(self, **_kwargs: Any) -> Any:
        raise ClientError({"Error": {"Code": self.code}}, "GetObject")


@pytest.mark.parametrize("code", ["404", "NoSuchKey", "NotFound"])
def test_get_object_says_none_for_an_absent_key(code: str) -> None:
    service = _configured()
    service._client = _Raising(code)
    assert service.get_object("k") is None


def test_get_object_still_raises_for_any_other_storage_error() -> None:
    service = _configured()
    service._client = _Raising("InternalError")
    with pytest.raises(Exception, match="GetObject"):
        service.get_object("k")
