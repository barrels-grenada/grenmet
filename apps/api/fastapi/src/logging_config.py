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
        line.update(message_dict)
        for key, value in record.__dict__.items():
            if key not in _RECORD_ATTRS and not key.startswith("_"):
                line[key] = value
        # The request filter stores "-" outside a request; that value is kept.
        request_id = record.__dict__.get("request_id")
        if request_id and request_id != "-":
            line["request_id"] = request_id
        organisation_id = record.__dict__.get("organisation_id")
        if organisation_id and organisation_id != "-":
            line["organisation_id"] = organisation_id
        return json.dumps(line, default=_json_default, ensure_ascii=True)


def configure_logging(level: str = "INFO") -> None:
    """Configure the root logger with structured JSON output.

    Call once at application startup. In local development, set
    LOG_FORMAT=text to get human-readable output instead.
    """
    log_format = os.getenv("LOG_FORMAT", "json")
    log_level = getattr(logging, os.getenv("LOG_LEVEL", level).upper(), logging.INFO)

    handler = logging.StreamHandler()
    handler.addFilter(RequestIdFilter())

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
