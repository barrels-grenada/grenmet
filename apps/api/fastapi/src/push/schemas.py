import re
from typing import Annotated
from urllib.parse import urlsplit

from pydantic import AfterValidator, Field, StringConstraints
from urllib3.exceptions import LocationParseError
from urllib3.util import parse_url

from src.models import BaseModel

from .constants import ALLOWED_ENDPOINT_SUFFIXES, PUSH_LIST_KEYS

#: Backslash, whitespace and control characters: parsers disagree on them.
_UNSAFE_CHARACTERS = re.compile(r"[\\\s\x00-\x1f\x7f]")
#: A push service host is a plain DNS name: no percent-encoding, no IP literal.
_PLAIN_HOST = re.compile(r"[a-z0-9.-]+")


def _host_is_listed(host: str) -> bool:
    return any(
        host == suffix or host.endswith(f".{suffix}")
        for suffix in ALLOWED_ENDPOINT_SUFFIXES
    )


def endpoint_is_allowed(endpoint: str) -> bool:
    """True when ``endpoint`` is https on a listed push service, read the same way by
    every parser on the way to the socket.

    pywebpush sends with requests and urllib3, which read a URL differently from
    ``urllib.parse``: for ``https://evil.example\\@fcm.googleapis.com/x`` urlsplit
    sees the host ``fcm.googleapis.com`` but urllib3 treats the backslash as the end
    of the authority and connects to ``evil.example`` (#2389). So a backslash,
    whitespace or a control character anywhere, any ``@`` in the authority
    (credentials), an empty port or one other than 443 and any other scheme are
    refused, the host must be a plain DNS name (letters, digits, dots and hyphens),
    and urllib3's host must equal urlsplit's host and be on the list."""
    if _UNSAFE_CHARACTERS.search(endpoint):
        return False
    try:
        parts = urlsplit(endpoint)
        port = parts.port
        connect_host = parse_url(endpoint).host
    except ValueError, LocationParseError:
        return False
    if parts.scheme != "https" or "@" in parts.netloc or parts.netloc.endswith(":"):
        return False
    if parts.username is not None or parts.password is not None:
        return False
    if port not in (None, 443):
        return False
    host = (parts.hostname or "").lower()
    if not _PLAIN_HOST.fullmatch(host) or (connect_host or "").lower() != host:
        return False
    return _host_is_listed(host)


def _check_endpoint(value: str) -> str:
    if not endpoint_is_allowed(value):
        raise ValueError("Unsupported push service endpoint")
    return value


def _check_list_key(value: str) -> str:
    if value not in PUSH_LIST_KEYS:
        raise ValueError("Unknown push list")
    return value


Endpoint = Annotated[
    str,
    StringConstraints(min_length=10, max_length=2048),
    AfterValidator(_check_endpoint),
]
Base64UrlKey = Annotated[
    str, StringConstraints(min_length=8, max_length=255, pattern=r"^[A-Za-z0-9_-]+=*$")
]


class PushKeys(BaseModel):
    p256dh: Base64UrlKey
    auth: Base64UrlKey


class PushSubscribeRequest(BaseModel):
    list_key: Annotated[str, AfterValidator(_check_list_key)] = Field(
        default="gms-alerts", description="Push list key, e.g. 'gms-alerts'."
    )
    endpoint: Endpoint = Field(
        description="PushSubscription.endpoint from the browser."
    )
    keys: PushKeys


class PushUnsubscribeRequest(BaseModel):
    endpoint: Annotated[str, StringConstraints(min_length=10, max_length=2048)]


class PushAccepted(BaseModel):
    message: str


class VapidPublicKey(BaseModel):
    enabled: bool = Field(description="False when browser push is not configured.")
    public_key: str | None = Field(
        default=None, description="applicationServerKey for pushManager.subscribe."
    )


class DeviceEndpoint(BaseModel):
    endpoint: Endpoint


class DeviceSubscription(DeviceEndpoint):
    keys: PushKeys


class DeviceStatus(BaseModel):
    enabled: bool
