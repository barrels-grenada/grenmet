import ipaddress
import logging
import re
import socket
from collections.abc import Sequence
from datetime import UTC, datetime
from typing import Any
from urllib.parse import urlparse, urlsplit
from uuid import UUID

from fastapi.concurrency import run_in_threadpool
from shapely.geometry import shape
from shapely.validation import explain_validity

from src.cap.exceptions import (
    CapFeedUrlError,
    CapHostRefusedError,
    CapImportError,
    CapWebhookUrlError,
)
from src.cap.levels import validate_level, validate_sectors
from src.cap.models import CapMessageType, CapScope, CapStatus
from src.cap.schemas import (
    CapAlertPublic,
    CapAreaPublic,
    CapNameValue,
    CapReferenceBase,
    CapValidationResult,
    cap_name_problem,
)
from src.config import settings
from src.utils import safe_url
from src.utils.datetime import utc_now
from src.webhooks_out.ssrf import UnsafeTargetError, check_url

logger = logging.getLogger(__name__)

# Cap the response body pulled from an external CAP source (memory-DoS guard).
MAX_IMPORT_BYTES = 5 * 1024 * 1024

_URL_CONTROL_OR_SPACE = re.compile(r"[\s\x00-\x1f\x7f]")


def validate_import_url(url: str) -> None:
    """Reject non-public CAP import URLs before any network I/O (SSRF guard).

    Pure/no-DNS: enforces http(s), forbids embedded credentials, and rejects
    literal private/loopback/link-local/reserved IPs and local hostnames.
    Host resolution is checked separately by ``ensure_public_host``.
    """
    try:
        parsed = urlparse(url)
    except ValueError as exc:  # e.g. a malformed IPv6 literal
        raise CapHostRefusedError("malformed URL") from exc
    if parsed.scheme not in ("http", "https"):
        raise CapHostRefusedError(f"unsupported URL scheme '{parsed.scheme or ''}'")
    if parsed.username or parsed.password:
        raise CapHostRefusedError("credentials in import URL are not allowed")
    host = parsed.hostname
    if not host:
        raise CapHostRefusedError("import URL has no host")
    if safe_url.is_local_name(host):
        raise CapHostRefusedError(f"host '{host}' is not permitted")
    try:
        ipaddress.ip_address(host)
    except ValueError:
        return  # a hostname — DNS-resolved addresses are checked in ensure_public_host
    if not safe_url.is_public_ip(host):
        raise CapHostRefusedError(f"host '{host}' resolves to a non-public address")


def validate_feed_url(url: str) -> None:
    """Save-time check for a registered feed URL: https on port 443, public literal host, no credentials.

    Runs the same pure checks as ``validate_import_url`` and adds the https-only rule.
    It does no DNS lookup: the ingest path resolves the host with ``ensure_public_host``
    before every fetch. Any refusal raises ``CapFeedUrlError`` with a fixed message; the
    reason is logged, not returned.
    """
    if _URL_CONTROL_OR_SPACE.search(url):
        logger.info(
            "CAP feed URL refused at save", extra={"reason": "control or space"}
        )
        raise CapFeedUrlError()
    try:
        parts = urlsplit(url)
        scheme = parts.scheme.lower()
        if scheme != "https":
            raise CapHostRefusedError(f"scheme '{scheme}' is not https")
        if parts.port not in (None, 443):  # .port raises ValueError when invalid
            raise CapHostRefusedError(f"port {parts.port} is not 443")
        validate_import_url(url)
    except (CapImportError, ValueError) as exc:
        logger.info("CAP feed URL refused at save", extra={"reason": str(exc)})
        raise CapFeedUrlError() from exc


async def validate_webhook_url(url: str) -> None:
    """Save-time SSRF check for a CAP webhook target: https, public addresses only.

    Reuses the outbound-webhook guard (``src.webhooks_out.ssrf``): https only, no
    credentials or fragment, and every resolved address must be globally routable.
    Refusal is a generic 422; the reason is logged, never returned.
    """
    try:
        await check_url(url)
    except UnsafeTargetError as exc:
        logger.info("CAP webhook URL refused at save", extra={"reason": str(exc)})
        raise CapWebhookUrlError() from exc


async def ensure_public_host(host: str) -> str:
    """Resolve ``host``, reject it if any address is non-public, and return the first address.

    The caller connects to the returned address (see ``src.webhooks_out.pinned_fetch``), so the
    name is not resolved a second time between this check and the connection.
    """
    try:
        infos = await run_in_threadpool(socket.getaddrinfo, host, None)
    except socket.gaierror as exc:
        raise CapHostRefusedError(
            f"could not resolve host '{host}': {exc}",
            temporary=exc.errno == socket.EAI_AGAIN,
        ) from exc
    addresses: list[str] = []
    for info in infos:
        addr = str(info[4][0])
        try:
            ip = ipaddress.ip_address(addr)
        except ValueError:
            continue
        if not safe_url.is_public_ip(ip):
            raise CapHostRefusedError(f"host '{host}' resolves to a non-public address")
        addresses.append(addr)
    if not addresses:
        raise CapHostRefusedError(f"could not resolve host '{host}'")
    return addresses[0]


def name_problems(
    *,
    msg_type: CapMessageType,
    identifier: str | None,
    sender: str | None,
    references: Sequence[CapReferenceBase],
) -> list[str]:
    """The identifiers and senders given here that break the CAP character rules.

    A Cancel repeats the sender and names the message as they were stored, so only its
    own identifier is looked at: a warning can always be withdrawn.
    """
    named = [("identifier", identifier)]
    if msg_type != CapMessageType.CANCEL:
        named.append(("sender", sender))
        for index, reference in enumerate(references, start=1):
            named.append((f"references[{index}].sender", reference.sender))
            named.append((f"references[{index}].identifier", reference.identifier))
    return [
        problem
        for field, value in named
        if value and (problem := cap_name_problem(value, field))
    ]


def identity_errors(alert: CapAlertPublic) -> list[str]:
    """What is wrong with the names a message carries: its own and those it refers to.

    Checked on submit and on publish. An imported message keeps what its sender wrote,
    and a Cancel is never held back.
    """
    if alert.import_source is not None or alert.msg_type == CapMessageType.CANCEL:
        return []
    errors: list[str] = []
    # Nothing checks or withdraws what an Alert refers to.
    if alert.msg_type == CapMessageType.ALERT and alert.references:
        errors.append("an Alert takes no references: use an Update or a Cancel")
    errors.extend(
        name_problems(
            msg_type=alert.msg_type,
            identifier=alert.identifier,
            sender=alert.sender,
            references=alert.references,
        )
    )
    return errors


def validate_cap_alert(alert: CapAlertPublic) -> CapValidationResult:
    errors: list[str] = []
    warnings: list[str] = []

    if not alert.identifier:
        errors.append("identifier is required")
    if not alert.sender:
        errors.append("sender is required")
    if not alert.sent:
        errors.append("sent is required")
    if alert.scope == CapScope.RESTRICTED and not alert.restriction:
        errors.append("restriction is required when scope is Restricted")
    if alert.scope == CapScope.PRIVATE and not alert.addresses:
        errors.append("addresses are required when scope is Private")
    if alert.msg_type != CapMessageType.ALERT and not alert.references:
        errors.append("references are required for Update, Cancel, Ack, and Error")
    errors.extend(identity_errors(alert))
    if (
        alert.msg_type in (CapMessageType.ALERT, CapMessageType.UPDATE)
        and not alert.info
    ):
        errors.append("at least one info block is required")
    # Staging is for practice. The rule asks for that exact word, so a missing or
    # unknown setting never stops a real warning on live. A Cancel stays free.
    if (
        settings.ENVIRONMENT == "staging"
        and alert.status == CapStatus.ACTUAL
        and alert.msg_type != CapMessageType.CANCEL
    ):
        # An Update keeps the status of the warning it changes, so there the way
        # out is to cancel that warning.
        errors.append(
            "This is the practice site: an Actual warning cannot be published here. "
            + (
                "Cancel the earlier warning instead"
                if alert.msg_type == CapMessageType.UPDATE
                else "Set Status to Exercise"
            )
        )
    # A real warning (not a test, exercise or cancellation) needs an expiry and,
    # when public, an area. Cancellations stay exempt so a flawed warning can
    # always be withdrawn.
    issued_warning = alert.status == CapStatus.ACTUAL and alert.msg_type in (
        CapMessageType.ALERT,
        CapMessageType.UPDATE,
    )

    for info_index, info in enumerate(alert.info, start=1):
        prefix = f"info[{info_index}]"
        if not info.categories:
            errors.append(f"{prefix}.category is required")
        if not info.event:
            errors.append(f"{prefix}.event is required")
        if not info.headline:
            errors.append(f"{prefix}.headline is required")
        if not info.description:
            errors.append(f"{prefix}.description is required")
        if info.effective and info.onset and info.onset < info.effective:
            errors.append(f"{prefix}.onset must be on or after effective")
        if info.onset and info.expires and info.expires <= info.onset:
            errors.append(f"{prefix}.expires must be after onset")
        if info.effective and info.expires and info.expires <= info.effective:
            errors.append(f"{prefix}.expires must be after effective")
        if info.expires and _as_naive_utc(info.expires) <= utc_now():
            warnings.append(f"{prefix}.expires is in the past")
        if issued_warning and not info.expires:
            # Without an author-set expiry a warning's active window falls back to a
            # default, so public feeds may keep showing it (ADR-0056, #1312).
            errors.append(f"{prefix}.expires is required for an Actual warning")
        if not info.areas:
            if issued_warning and alert.scope == CapScope.PUBLIC:
                errors.append(f"{prefix} needs an area for an Actual public warning")
            else:
                warnings.append(f"{prefix} has no area blocks")
        level_errors, level_warnings = validate_level(
            info.parameters, info.severity, prefix
        )
        errors.extend(level_errors)
        warnings.extend(level_warnings)
        errors.extend(validate_sectors(info.parameters, prefix))
        errors.extend(_validate_source_bulletin_link(info.parameters, prefix))
        for area_index, area in enumerate(info.areas, start=1):
            area_prefix = f"{prefix}.area[{area_index}]"
            if not area.area_desc:
                errors.append(f"{area_prefix}.area_desc is required")
            if (
                area.altitude is not None
                and area.ceiling is not None
                and area.ceiling < area.altitude
            ):
                errors.append(f"{area_prefix}.ceiling must be above altitude")
            geom_error = _validate_geometry(area.geometry)
            if geom_error:
                errors.append(f"{area_prefix}.geometry {geom_error}")
            errors.extend(
                f"{area_prefix} {problem}" for problem in _coordinate_range_errors(area)
            )

    return CapValidationResult(is_valid=not errors, errors=errors, warnings=warnings)


_SOURCE_BULLETIN_KEYS = {
    "GMS:source-bulletin-kind",
    "GMS:source-bulletin-id",
    "GMS:source-bulletin-revision",
}


def _validate_source_bulletin_link(
    parameters: list[CapNameValue], prefix: str
) -> list[str]:
    entries = [item for item in parameters if item.value_name in _SOURCE_BULLETIN_KEYS]
    if not entries:
        return []
    values = {item.value_name: item.value for item in entries}
    if len(entries) != 3 or set(values) != _SOURCE_BULLETIN_KEYS:
        return [f"{prefix} source bulletin requires kind, ID, and revision once each"]
    try:
        source_id = UUID(values["GMS:source-bulletin-id"])
    except ValueError:
        return [f"{prefix} source bulletin ID must be a UUID"]
    if str(source_id) != values["GMS:source-bulletin-id"].lower():
        return [f"{prefix} source bulletin ID must be a canonical UUID"]
    if not re.fullmatch(r"[1-9][0-9]*", values["GMS:source-bulletin-revision"]):
        return [f"{prefix} source bulletin revision must be a positive integer"]
    if not re.fullmatch(r"[a-z][a-z0-9_-]*", values["GMS:source-bulletin-kind"]):
        return [f"{prefix} source bulletin kind is invalid"]
    return []


def _validate_geometry(geojson: dict[str, Any] | None) -> str | None:
    """Validate a GeoJSON geometry with shapely; None if absent or valid."""
    if not geojson:
        return None
    try:
        geom = shape(geojson)
    except Exception as exc:
        return f"is malformed: {exc}"
    if not geom.is_valid:
        return f"is invalid: {explain_validity(geom)}"
    return None


def _in_range(lon: float, lat: float) -> bool:
    return -180 <= lon <= 180 and -90 <= lat <= 90


def _coordinate_range_errors(area: CapAreaPublic) -> list[str]:
    """Every point must be a real place: longitude ±180, latitude ±90.

    Stored polygons are [lon, lat] (see ``xml._parse_polygon``); circles are
    {lat, lon, radius}. Idea from wmo-raf/cap-aggregator's polygon check
    (ADR-0056 item 6).
    """
    problems: list[str] = []
    rings = list(area.polygons) + [
        ring for multipolygon in area.multipolygons for ring in multipolygon
    ]
    if any(
        len(point) >= 2 and not _in_range(point[0], point[1])
        for ring in rings
        for point in ring
    ):
        problems.append(
            "polygon has a coordinate outside latitude ±90 or longitude ±180"
        )
    for circle in area.circles:
        if "lat" not in circle or "lon" not in circle:
            problems.append("circle needs a centre latitude and longitude")
            break
        if not _in_range(circle["lon"], circle["lat"]):
            problems.append("circle centre is outside latitude ±90 or longitude ±180")
            break
        if circle.get("radius", 0.0) < 0:
            problems.append("circle radius must not be negative")
            break
    if area.geometry:
        try:
            min_lon, min_lat, max_lon, max_lat = shape(area.geometry).bounds
        except Exception:
            return problems
        if not (_in_range(min_lon, min_lat) and _in_range(max_lon, max_lat)):
            problems.append(
                "geometry has a coordinate outside latitude ±90 or longitude ±180"
            )
    return problems


def _as_naive_utc(value: datetime) -> datetime:
    if value.tzinfo is None:
        return value
    return value.astimezone(UTC).replace(tzinfo=None)
