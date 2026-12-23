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


class Refusal(Exception):
    def __init__(self, status: int = 0, retry_after: str = "") -> None:
        self.status = status
        self.retry_after = retry_after

    def delay(self, now: datetime) -> float:
        value = self.retry_after.strip()
        try:
            if value.isdecimal():
                return min(3600, int(value))
            return min(3600, (parsedate_to_datetime(value) - now).total_seconds())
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
    stopped: bool = False
    failures: int = 0
    retry_at: float = 0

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

    def post(self, route: str, body: bytes, token: str = "") -> dict[str, Any]:
        headers = {"Content-Type": "application/json"}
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
                        response.status, response.getheader("Retry-After", "")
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

    def pair(self, code: str) -> tuple[Device, str]:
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

    def heartbeat(self, device: Device, count: int, oldest: str | None) -> None:
        body = encode(
            {
                "agent_version": VERSION,
                "pending_count": count,
                "oldest_pending_at": oldest,
            }
        )
        self.post(AGENTS + "/heartbeats", body, device.device_token)
