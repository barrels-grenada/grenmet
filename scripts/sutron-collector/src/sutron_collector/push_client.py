"""Direct HTTPS requests. Never follow redirects or surface remote error text."""

import http.client
import json
import re
from contextlib import closing
from dataclasses import dataclass, field
from datetime import datetime
from email.utils import parsedate_to_datetime
from typing import Any
from urllib.parse import urlsplit

VERSION = "0.1.0"
AGENTS = "/organisations/public/push-agents"
MAX_REPLY = 64 * 1024
MAX_BACKOFF = 3600
MAX_UPLOAD_DELAY = 26 * 3600


def early_readings(response: http.client.HTTPResponse) -> set[int]:
    try:
        data = response.read(MAX_REPLY + 1)
        if len(data) > MAX_REPLY or response.length:
            return set()
        reply = json.loads(data)
    except http.client.HTTPException, OSError, ValueError, RecursionError:
        return set()
    errors = reply.get("errors") if isinstance(reply, dict) else None
    indices: set[int] = set()
    if isinstance(errors, list):
        for error in errors:
            if not isinstance(error, dict) or error.get("type") != "reading_too_early":
                continue
            loc = error.get("loc")
            if isinstance(loc, list) and loc[:1] == ["body"]:
                loc = loc[1:]
            if (
                isinstance(loc, list)
                and len(loc) == 3
                and loc[0] == "readings"
                and type(loc[1]) is int
                and loc[2] == "observed_at"
            ):
                indices.add(loc[1])
    return indices


class Refusal(Exception):
    def __init__(
        self, status: int = 0, retry_after: str = "", early: set[int] | None = None
    ) -> None:
        self.status = status
        self.retry_after = retry_after
        self.early = early or set()

    def delay(self, now: datetime, limit: int = MAX_BACKOFF) -> float:
        value = self.retry_after.strip()
        try:
            if value.isdecimal():
                return min(limit, int(value))
            return min(limit, (parsedate_to_datetime(value) - now).total_seconds())
        except TypeError, ValueError, OverflowError:
            return 0


@dataclass
class Device:
    url: str
    device_id: str
    organisation_id: str
    binding_id: str
    device_token: str = field(repr=False)
    expires_at: str
    archive_station_id: int | None = None
    stopped: bool = False
    failures: int = 0
    retry_at: float = 0
    upload_limited: bool = False
    heartbeat_retry_at: float = 0

    def __post_init__(self) -> None:
        if not all((self.device_id, self.organisation_id, self.binding_id)):
            raise ValueError
        # A station id, which may hold dots. A leading dot could change the address.
        if not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9._-]*", self.binding_id):
            raise ValueError
        if not re.fullmatch(r"[a-zA-Z0-9._~-]+", self.device_token):
            raise ValueError
        if datetime.fromisoformat(self.expires_at).utcoffset() is None:
            raise ValueError
        station_id = self.archive_station_id
        if station_id is not None and type(station_id) is not int:
            raise ValueError


def encode(body: object) -> bytes:
    return json.dumps(body, separators=(",", ":")).encode()


class Client:
    def __init__(self, url: str, allow_local_http: bool) -> None:
        parts = urlsplit(url)
        local = allow_local_http and parts.hostname in ("localhost", "127.0.0.1")
        if parts.scheme != "https" and not (local and parts.scheme == "http"):
            raise ValueError
        if (
            not parts.hostname
            or parts.username is not None
            or parts.query
            or parts.fragment
        ):
            raise ValueError
        self.url = url
        self.base = parts.path.rstrip("/")
        self.host = parts.hostname
        self.port = parts.port
        self.secure = parts.scheme == "https"

    def same_address(self, other: Client) -> bool:
        def address(client: Client) -> tuple[bool, str, int, str]:
            port = client.port or (443 if client.secure else 80)
            return client.secure, client.host, port, client.base

        return address(self) == address(other)

    def post(self, route: str, body: bytes, token: str = "") -> dict[str, Any]:
        headers = {
            "Content-Type": "application/json",
            "User-Agent": f"barrels-station-sender/{VERSION}",
        }
        if token:
            headers["Authorization"] = f"Bearer {token}"
        kind = (
            http.client.HTTPSConnection if self.secure else http.client.HTTPConnection
        )
        try:
            # The constructor refuses a malformed host, so it belongs in here.
            with closing(kind(self.host, self.port, timeout=15)) as connection:
                connection.request("POST", self.base + route, body, headers)
                response = connection.getresponse()
                if not 200 <= response.status < 300:
                    raise Refusal(
                        response.status,
                        response.getheader("Retry-After", ""),
                        early_readings(response) if response.status == 422 else None,
                    )
                data = response.read(MAX_REPLY + 1)
                if len(data) > MAX_REPLY or response.length:
                    raise Refusal()
                result = json.loads(data or b"{}")
                if not isinstance(result, dict):
                    raise Refusal()
                return result
        except http.client.HTTPException, OSError, ValueError, RecursionError:
            raise Refusal() from None

    def pair(self, code: str, archive_station_id: int) -> tuple[Device, str]:
        body = encode({"code": code, "agent_version": VERSION})
        reply = self.post(AGENTS + "/pairings", body)
        if not code or reply.get("purpose") != "station_readings":
            raise ValueError
        device = Device(
            self.url,
            reply["device_id"],
            reply["organisation_id"],
            reply["binding_id"],
            reply["device_token"],
            reply["expires_at"],
            archive_station_id,
        )
        label = reply["label"]
        if not isinstance(label, str) or not label.isprintable():
            raise ValueError
        if any(
            secret in label + device.binding_id
            for secret in (code, device.device_token)
        ):
            raise ValueError
        return device, label

    def heartbeat(
        self, device: Device, count: int, oldest: str | None, *, omit_oldest: bool
    ) -> None:
        body: dict[str, str | int | None] = {
            "agent_version": VERSION,
            "pending_count": min(count, 1_000_000),
        }
        if not omit_oldest:
            body["oldest_pending_at"] = oldest
        self.post(AGENTS + "/heartbeats", encode(body), device.device_token)
