"""Content-minimising Sentry policy shared by HTTP and CAP workers."""

import inspect
import logging
import os
import re
from typing import Any
from urllib.parse import urlsplit

from sentry_sdk.integrations.logging import LoggingIntegration

# Tags without customer content or identity; must match the web scrubber in
# packages/ui/src/lib/sentry-privacy.ts. `request_id` is a random per-request
# token (src/request_context.py) that links an event to its log lines.
# `user_id` and `org_id` are opaque internal database IDs, allowed by ADR-0037;
# never names, emails or phone numbers.
SAFE_TAGS = frozenset({"area", "digest", "org_id", "request_id", "user_id"})

# `user_id` must look like a UUID or short token, so an email put there is dropped.
_OPAQUE_ID = re.compile(r"[A-Za-z0-9_-]{1,64}")


# Tags a phone app's error report carries (src/monitoring/service.py). Each has
# a value rule, so only a code name, a hex digest or a short version gets through.
CLIENT_ERROR_TAG_RULES = {
    "app": re.compile(r"[a-z][a-z0-9-]{0,39}"),
    "error_class": re.compile(r"[A-Za-z_][A-Za-z0-9_]{0,63}"),
    "release": re.compile(r"[A-Za-z0-9._+-]{1,32}"),
}


def _tag_allowed(key: str, value: object) -> bool:
    if not isinstance(value, str):
        return False
    if key in CLIENT_ERROR_TAG_RULES:
        return CLIENT_ERROR_TAG_RULES[key].fullmatch(value) is not None
    if key not in SAFE_TAGS:
        return False
    return key != "user_id" or _OPAQUE_ID.fullmatch(value) is not None


_URL_TEXT = re.compile(r"\b[a-z][a-z0-9+.-]*://\S+", re.IGNORECASE)
# Long tokens with at least one digit (IDs, keys); long code words have none.
_TOKEN_TEXT = re.compile(r"\b(?=[A-Za-z_-]*\d)[A-Za-z0-9_-]{20,}\b")
_QUOTED_TEXT = re.compile(r"([\"'`])([^\"'`]*)\1")
_IDENTIFIER = re.compile(r"[A-Za-z_][\w.]{0,40}")
SAFE_TEXT_LIMIT = 200


def safe_error_text(text: str) -> str:
    """An error message with anything that could be customer content masked.

    Links, emails, long numbers, tokens and quoted text other than a code name
    become placeholders. Mirrors ``safeErrorText`` in
    packages/ui/src/lib/sentry-privacy.ts.
    """
    text = _URL_TEXT.sub("<url>", text)
    text = _EMAIL.sub("<email>", text)
    text = _TOKEN_TEXT.sub("<id>", text)
    text = _LONG_NUMBER.sub("<number>", text)
    # Code names come in single quotes; double quotes hold data, always masked.
    text = _QUOTED_TEXT.sub(
        lambda m: (
            m.group(0)
            if m.group(1) != '"' and _IDENTIFIER.fullmatch(m.group(2))
            else f"{m.group(1)}<text>{m.group(1)}"
        ),
        text,
    )
    return text[:SAFE_TEXT_LIMIT]


def _fixed_message_error(hint: dict[str, Any]) -> bool:
    """True when the raised exception is an ``AppException`` with a fixed message.

    Only subclasses whose ``__init__`` takes no arguments qualify: their message
    is a sentence written in this code base and cannot carry request data. A
    message built with formatting (for example a provider's name) stays
    redacted, because masking cannot recognise a name (ADR-0037).
    """
    from src.exceptions import AppException

    exc_info = hint.get("exc_info") if isinstance(hint, dict) else None
    if not isinstance(exc_info, tuple) or len(exc_info) < 2:
        return False
    error = exc_info[1]
    if not isinstance(error, AppException) or type(error) is AppException:
        return False
    try:
        parameters = inspect.signature(type(error).__init__).parameters
    except TypeError, ValueError:
        return False
    return list(parameters) == ["self"]


def _expected_refusal(hint: dict[str, Any]) -> bool:
    """A deliberate refusal marked ``report_to_sentry = False`` (src.exceptions)."""
    exc_info = hint.get("exc_info") if isinstance(hint, dict) else None
    if not exc_info or len(exc_info) < 2:
        return False
    return getattr(exc_info[1], "report_to_sentry", True) is False


def scrub_sentry_event(
    event: dict[str, Any], hint: dict[str, Any]
) -> dict[str, Any] | None:
    """Retain error types/stacks, never request payloads, locals or draft content.

    Drops deliberate refusals marked ``report_to_sentry = False`` (break-test
    28 Nov 2026: 22 refused sign-ins fired the critical staging alert)."""
    if _expected_refusal(hint):
        return None
    had_logentry = bool(event.get("logentry"))
    tags = event.get("tags")
    safe_tags = (
        {k: v for k, v in tags.items() if _tag_allowed(k, v)}
        if isinstance(tags, dict)
        else {}
    )
    for key in (
        "user",
        "request",
        "extra",
        "breadcrumbs",
        "contexts",
        "tags",
        "logentry",
        "transaction",
    ):
        event.pop(key, None)
    if safe_tags:
        event["tags"] = safe_tags
    if event.get("message"):
        event["message"] = "[redacted]"
    elif had_logentry:
        event["message"] = "Log event (details redacted)"
    values = event.get("exception", {}).get("values", [])
    own = _fixed_message_error(hint)
    for index, exception in enumerate(values):
        if exception.get("value"):
            # Sentry lists chained exceptions oldest first; the raised one is last.
            keep = own and index == len(values) - 1
            exception["value"] = (
                safe_error_text(exception["value"]) if keep else "[redacted]"
            )
        for frame in exception.get("stacktrace", {}).get("frames", []):
            frame.pop("vars", None)
    return event


# Sentry Logs (warnings and errors from Python logging). The log line on stdout is
# lost when its container is replaced, so a warning such as a failed readiness
# check is otherwise invisible after a deploy (#1241). Only the call's template
# is sent: values formatted into it can be personal data (ADR-0037), so text
# values become a placeholder and only numbers stay.
LOG_BODY_LIMIT = 500
_TEXT_PLACEHOLDER = "<text>"
_LOG_FORMAT_FIELD = re.compile(r"%(?:\([^)]*\))?[-#0 +]*\d*(?:\.\d+)?[sdifrxXeEgGc%]")
_EMAIL = re.compile(r"[^\s@<>\"']+@[^\s@<>\"']+\.[A-Za-z]{2,}")
# Seven or more digits, optionally grouped: phone numbers, account numbers.
_LONG_NUMBER = re.compile(r"\+?\d(?:[\s().-]*\d){6,}")
# Technical attributes the SDK adds about the code, host and runtime.
_SAFE_LOG_PREFIXES = (
    "code.",
    "logger.",
    "thread.",
    "process.",
    "server.",
    "os.",
    "sentry.environment",
    "sentry.release",
    "sentry.sdk.",
    "sentry.origin",
)
# Structured `extra=` fields that are technical or internal IDs (ADR-0037).
_SAFE_LOG_FIELDS = SAFE_TAGS | frozenset(
    {
        "organisation_id",
        "actor_id",
        "subject_id",
        "target_id",
        "error_type",
        "bucket_kind",
        "route_template",
    }
)


def _redacted(text: str) -> str:
    text = _EMAIL.sub("<email>", text)
    return _LONG_NUMBER.sub("<number>", text)


# `area` and `error_type` are code names (a module area, an exception class).
_CODE_NAME = re.compile(r"[A-Za-z_][A-Za-z0-9_.]{0,63}")
# A route's path as declared ("/cases/{case_id}"), never the path that was asked for.
_ROUTE_TEMPLATE = re.compile(r"unmatched|/[A-Za-z0-9_./{}-]{0,200}")


def _log_field_allowed(key: str, value: object) -> bool:
    if key not in _SAFE_LOG_FIELDS or not isinstance(value, str):
        return False
    if key == "route_template":
        pattern = _ROUTE_TEMPLATE
    elif key in {"area", "error_type", "bucket_kind"}:
        pattern = _CODE_NAME
    else:
        pattern = _OPAQUE_ID
    return pattern.fullmatch(value) is not None


def _rendered_template(template: str, attributes: dict[str, Any]) -> str:
    """The template with numbers filled in and every text value as a placeholder."""
    index = 0

    def value(match: re.Match[str]) -> str:
        nonlocal index
        field = match.group(0)
        if field == "%%":
            return "%"
        if field.startswith("%("):
            name = field[2 : field.index(")")]
        else:
            name = str(index)
            index += 1
        parameter = attributes.get(f"sentry.message.parameter.{name}")
        if isinstance(parameter, bool) or not isinstance(parameter, int | float):
            return _TEXT_PLACEHOLDER
        return str(parameter)

    return _LOG_FORMAT_FIELD.sub(value, template)


def scrub_sentry_log(log: dict[str, Any], _hint: dict[str, Any]) -> dict[str, Any]:
    """Keep where and how severe; never the values a log call formatted in."""
    attributes = log.get("attributes")
    attributes = attributes if isinstance(attributes, dict) else {}
    template = attributes.get("sentry.message.template")
    body = (
        _rendered_template(template, attributes)
        if isinstance(template, str)
        else str(log.get("body") or "")
    )
    log["body"] = _redacted(body)[:LOG_BODY_LIMIT]
    log["attributes"] = {
        key: value
        for key, value in attributes.items()
        if (
            key.startswith(_SAFE_LOG_PREFIXES) and not key.startswith("sentry.message.")
        )
        or _log_field_allowed(key, value)
    }
    return log


def _logs_enabled() -> bool:
    return os.environ.get("SENTRY_LOGS_ENABLED", "true").lower() not in {
        "0",
        "false",
        "no",
    }


def _origin(url: str) -> str:
    """The scheme and host of a URL: no userinfo, path, query or fragment."""
    try:
        parts = urlsplit(url)
    except ValueError:
        return "<url>"
    if not parts.scheme or not parts.netloc:
        return "<url>"
    return f"{parts.scheme}://{parts.netloc.rsplit('@', 1)[-1]}"


#: The only HTTP breadcrumb fields that may leave the process. The SDK also records
#: ``http.query`` and ``http.fragment``, which can carry a secret token.
_HTTP_CRUMB_KEYS = frozenset({"method", "status_code", "reason"})


def scrub_sentry_breadcrumb(
    crumb: dict[str, Any], _hint: dict[str, Any]
) -> dict[str, Any] | None:
    """Keep an HTTP breadcrumb's method, status and host only, never its path or query.

    The HTTP client integrations record the full URL plus ``http.query`` and
    ``http.fragment``; a path, query or fragment can carry a secret token (#1977).
    Any breadcrumb that looks like an HTTP one is reduced to the whitelist, and any
    URL in its message is reduced to scheme and host. Never raises: a breadcrumb
    that cannot be scrubbed is dropped (returns None).
    """
    try:
        data = crumb.get("data")
        if isinstance(data, dict) and (
            "url" in data or any(str(key).startswith("http.") for key in data)
        ):
            kept: dict[str, Any] = {
                key: value for key, value in data.items() if key in _HTTP_CRUMB_KEYS
            }
            if isinstance(data.get("url"), str):
                kept["url"] = _origin(data["url"])
            crumb["data"] = kept
        message = crumb.get("message")
        if isinstance(message, str):
            crumb["message"] = _URL_TEXT.sub(
                lambda match: _origin(match.group(0)), message
            )
        return crumb
    except Exception:
        return None


def sentry_options() -> dict[str, Any]:
    return {
        "send_default_pii": False,
        "include_local_variables": False,
        "max_request_body_size": "never",
        "traces_sample_rate": 0.0,
        # No sentry-trace or baggage header on requests to other services.
        "trace_propagation_targets": [],
        "before_send": scrub_sentry_event,
        "before_send_transaction": lambda _event, _hint: None,
        "before_breadcrumb": scrub_sentry_breadcrumb,
        "release": os.environ.get("SENTRY_RELEASE"),
        "enable_logs": _logs_enabled(),
        "before_send_log": scrub_sentry_log,
        # Warnings and errors become Sentry Logs; errors still become issues.
        "integrations": [LoggingIntegration(sentry_logs_level=logging.WARNING)],
    }
