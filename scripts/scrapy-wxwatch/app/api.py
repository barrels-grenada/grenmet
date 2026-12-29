"""Small collector client; never follows redirects carrying its worker credential."""

import hashlib
import json
import os
import re
from http.client import HTTPException
from urllib.error import HTTPError
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener

from app.config import is_this_computer, require_https


class ArchiveApiError(RuntimeError):
    def __init__(self, status: int, path: str) -> None:
        super().__init__(f"Archive API returned HTTP {status} for {path}")
        self.status = status


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


class ArchiveClient:
    def __init__(self, base_url=None, token=None):
        self.base_url = (
            base_url
            or os.getenv("WXWATCH_API_URL", "http://127.0.0.1:8000/api/v1/wxwatch")
        ).rstrip("/")
        self.token = token or os.getenv("WXWATCH_INGEST_TOKEN", "")
        require_https("WXWATCH_API_URL", self.base_url)
        if len(self.token) < 32:
            raise ValueError(
                "WXWATCH_INGEST_TOKEN must contain at least 32 characters and match FastAPI"
            )
        # http.client repeats a header that it refuses, and with it the token.
        if not re.fullmatch(r"[!-~]+", self.token):
            raise ValueError(
                "WXWATCH_INGEST_TOKEN must not contain a space or a line break"
            )
        # An API on this computer is asked directly, whatever proxy the machine uses.
        direct = [ProxyHandler({})] if is_this_computer(self.base_url) else []
        self.opener = build_opener(NoRedirect(), *direct)

    def post(self, path, payload):
        request = Request(
            self.base_url + path,
            data=json.dumps(payload).encode(),
            headers={
                "Authorization": "Bearer " + self.token,
                "Content-Type": "application/json",
            },
            method="POST",
        )
        try:
            with self.opener.open(request, timeout=20) as response:
                data = response.read()
                return json.loads(data) if data else None
        except HTTPError as exc:
            # Do not print request headers or arbitrary upstream bodies.
            raise ArchiveApiError(exc.code, path) from None

    def verify_public_image(self, image_id: int, size: int, checksum: str) -> None:
        """Download a public image without sending the collector key."""
        path = f"/public/images/{image_id}"
        try:
            try:
                response = self.opener.open(Request(self.base_url + path), timeout=20)
            except HTTPError as redirect:
                with redirect:
                    location = redirect.headers.get("Location")
                    if redirect.code != 307 or not location:
                        raise
                require_https("Public image redirect", location)
                response = self.opener.open(Request(location), timeout=20)
            with response:
                body = response.read(size + 1)
        except OSError, ValueError, HTTPException:
            # The signed download URL can contain a key.
            raise RuntimeError(f"Could not download public image {image_id}") from None
        if (
            len(body) != size
            or hashlib.md5(body, usedforsecurity=False).hexdigest() != checksum
        ):
            raise RuntimeError(f"Bytes do not match for public image {image_id}")


def image_payload(item, run_id):
    image = item["images"][0]
    fields = (
        "name",
        "fetched_at",
        "observation_time",
        "source_modified",
        "width",
        "height",
        "file_size_bytes",
        "frame_count",
        "file_format",
        "is_animated",
        "parent_url",
        "page_title",
        "etag",
        "mode",
        "raw_metadata",
    )
    result = {key: item.get(key) for key in fields}
    for key in ("width", "height", "file_size_bytes", "frame_count"):
        if not result[key]:
            result[key] = None
    result["raw_metadata"] = result.get("raw_metadata") or {}
    result["time_basis"] = item.get("time_basis", "legacy_unknown")
    result.update(
        run_id=run_id,
        storage_path=image["path"],
        checksum=image["checksum"],
        image_url=item["image_urls"][0],
        download_status=image.get("status"),
    )
    return result
