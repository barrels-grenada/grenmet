"""
Logging configuration: structured JSON to stdout, plus Sentry.

- JSON lines on stdout, read from the container logs (no APM agent is used)
- `request_id` / `organisation_id` link a line to its request and Sentry event
- Sentry captures exceptions and error logs independently via sentry_sdk.init,
  and warnings and above as scrubbed Sentry Logs (src/telemetry.py)
"""

import base64
import contextlib
import dataclasses
import datetime
import enum
import json
import logging
import os
import re
import traceback
from types import TracebackType
from typing import Any

from src.request_context import RequestIdFilter

# Attributes every LogRecord has; anything else on a record is an `extra=` field.
_RECORD_ATTRS = frozenset(logging.LogRecord("", 0, "", 0, "", None, None).__dict__) | {
    "message",
    "asctime",
}
_BASE_FIELDS = ("asctime", "levelname", "name", "message")
# A safety net for `extra=` fields and dict messages, by field name. It does not
# read message text, traceback text, or the inside of a dataclass or set, so
# callers still never pass those values.
# Numbers stay under the second pattern, because they are counts
# (`booking_tokens`, `phone_requests_removed`).
# Codes are named one by one: `status_code` or a station code must stay.
_SECRET_KEY = re.compile(
    r"(^|[_-])([ht]?otps?|pin)($|[_-])|otp_?code|passcode|passphrase|private[_-]?key"
    r"|(reset|verification|access|login|sign[_-]?in|recovery|backup)[_-]?code"
)
_SENSITIVE_KEY = re.compile(
    r"password|passwd|secret|token|authorization|cookie|credential|api[_-]?key"
    r"|email|phone|body|payload"
)
REDACTED = "[redacted]"
# Deeper than any real field; also ends a structure that contains itself.
_MAX_DEPTH = 6


def _safe(key: str, value: Any, depth: int = 0) -> Any:
    name = key.lower()
    if _SECRET_KEY.search(name):
        return REDACTED
    if _SENSITIVE_KEY.search(name) and not isinstance(value, int | float):
        return REDACTED
    if not isinstance(value, dict | list | tuple):
        return value
    if depth >= _MAX_DEPTH:
        return "[too deep]"
    if isinstance(value, dict):
        return {k: _safe(str(k), v, depth + 1) for k, v in value.items()}
    return [_safe(key, item, depth + 1) for item in value]


class _ProcessFilter(logging.Filter):
    """Which process and which build wrote the line."""

    def __init__(self, service: str) -> None:
        super().__init__()
        self.service = service
        self.release = os.getenv("SENTRY_RELEASE", "")

    def filter(self, record: logging.LogRecord) -> bool:
        record.service = self.service
        if self.release:
            record.release = self.release
        return True


def _json_default(value: object) -> Any:
    """Encode what ``json`` cannot, in the shapes the log pipeline already reads."""
    if isinstance(value, datetime.time | datetime.date | datetime.datetime):
        return value.isoformat()
    if isinstance(value, BaseException):
        return f"{value.__class__.__name__}: {value}"
    if isinstance(value, TracebackType):
        return "".join(traceback.format_tb(value)).strip()
    if isinstance(value, enum.Enum):
        return value.value
    if isinstance(value, enum.EnumMeta):
        members: list[enum.Enum] = list(value)
        return [member.value for member in members]
    if isinstance(value, bytes | bytearray):
        return base64.urlsafe_b64encode(value).decode("utf8")
    if dataclasses.is_dataclass(value) and not isinstance(value, type):
        return dataclasses.asdict(value)
    if isinstance(value, type):
        return value.__name__
    for render in (str, repr):
        with contextlib.suppress(Exception):
            return render(value)
    return "__could_not_encode__"


class _ContextJsonFormatter(logging.Formatter):
    """One JSON object per line: base fields, `extra=` fields, request context.

    Keys and value shapes match the python-json-logger output this replaced
    (#2627); ``tests/test_logging_config.py`` pins them.
    """

    def format(self, record: logging.LogRecord) -> str:
        message_dict: dict[str, Any] = {}
        if isinstance(record.msg, dict):
            message_dict = record.msg.copy()
            record.message = ""
        else:
            record.message = record.getMessage()
        record.asctime = self.formatTime(record, self.datefmt)

        if record.exc_info and not message_dict.get("exc_info"):
            message_dict["exc_info"] = self.formatException(record.exc_info)
        if not message_dict.get("exc_info") and record.exc_text:
            message_dict["exc_info"] = record.exc_text
        if record.stack_info and not message_dict.get("stack_info"):
            message_dict["stack_info"] = self.formatStack(record.stack_info)

        line: dict[str, Any] = {
            field: record.__dict__.get(field) for field in _BASE_FIELDS
        }
        line.update({k: _safe(str(k), v) for k, v in message_dict.items()})
        for key, value in record.__dict__.items():
            if key not in _RECORD_ATTRS and not key.startswith("_"):
                line[key] = _safe(key, value)
        # The request filter stores "-" outside a request; that value is kept.
        request_id = record.__dict__.get("request_id")
        if request_id and request_id != "-":
            line["request_id"] = request_id
        organisation_id = record.__dict__.get("organisation_id")
        if organisation_id and organisation_id != "-":
            line["organisation_id"] = organisation_id
        return json.dumps(line, default=_json_default, ensure_ascii=True)


def configure_logging(level: str = "INFO", *, service: str = "api") -> None:
    """Configure the root logger with structured JSON output.

    Call once at application startup. In local development, set
    LOG_FORMAT=text to get human-readable output instead.
    """
    log_format = os.getenv("LOG_FORMAT", "json")
    log_level = getattr(logging, os.getenv("LOG_LEVEL", level).upper(), logging.INFO)

    handler = logging.StreamHandler()
    handler.addFilter(RequestIdFilter())
    handler.addFilter(_ProcessFilter(service))

    if log_format == "text":
        handler.setFormatter(
            logging.Formatter(
                "%(asctime)s %(levelname)s [%(name)s] [%(request_id)s] [%(organisation_id)s] %(message)s",
                datefmt="%Y-%m-%dT%H:%M:%S",
            )
        )
    else:
        handler.setFormatter(
            _ContextJsonFormatter(
                fmt="%(asctime)s %(levelname)s %(name)s %(message)s",
                datefmt="%Y-%m-%dT%H:%M:%S",
            )
        )

    root = logging.getLogger()
    root.setLevel(log_level)
    root.handlers.clear()
    root.addHandler(handler)

    # Quieten noisy third-party loggers
    logging.getLogger("uvicorn.access").setLevel(logging.WARNING)
    logging.getLogger("sqlalchemy.engine").setLevel(logging.WARNING)
