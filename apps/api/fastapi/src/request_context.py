"""Per-request (or per-job) correlation ID shared by logs, Sentry events and the response.

The ID is random and carries no user data, so it is safe to log, tag in Sentry
and return to the browser. A caller-supplied ``X-Request-ID`` is reused only when
it is a short, plain token; anything else is replaced, so the header cannot be
used to inject log content.
"""

import logging
import re
import uuid
from contextvars import ContextVar, Token
from typing import Any

import sentry_sdk

REQUEST_ID_HEADER = "X-Request-ID"
_VALID_INCOMING = re.compile(r"[A-Za-z0-9._-]{8,64}")
_request_id: ContextVar[str | None] = ContextVar("request_id", default=None)
_organisation_id: ContextVar[str | None] = ContextVar("organisation_id", default=None)
_job_name: ContextVar[str | None] = ContextVar("job_name", default=None)


def resolve_request_id(incoming: str | None) -> str:
    """Reuse a well-formed incoming ID, otherwise generate a new one."""
    if incoming is not None and _VALID_INCOMING.fullmatch(incoming):
        return incoming
    return uuid.uuid4().hex


def bind_request_id(request_id: str) -> Token[str | None]:
    return _request_id.set(request_id)


def reset_request_id(token: Token[str | None]) -> None:
    _request_id.reset(token)


def current_request_id() -> str | None:
    return _request_id.get()


def bind_organisation_id(organisation_id: str) -> Token[str | None]:
    """Bind the active organisation (set by ``OrgContext``) to this request's logs."""
    sentry_sdk.set_tag("org_id", organisation_id)
    return _organisation_id.set(organisation_id)


def reset_organisation_id(token: Token[str | None]) -> None:
    _organisation_id.reset(token)


def current_organisation_id() -> str | None:
    return _organisation_id.get()


async def bind_job_context(ctx: dict[str, Any]) -> None:
    """ARQ ``on_job_start``: give each job run its own ID, as a request has.

    ARQ runs every job in its own task, so the values end with the job. Only cron
    job IDs (``cron:<function>:<time>``) carry the function's name.
    """
    job_id = str(ctx.get("job_id", ""))
    request_id = resolve_request_id(job_id)
    bind_request_id(request_id)
    sentry_sdk.set_tag("request_id", request_id)
    parts = job_id.split(":")
    is_cron = len(parts) > 2 and parts[0] == "cron"
    # A job registered by its path ("src.nhc.worker.drain_requests") keeps the name.
    _job_name.set(parts[1].rsplit(".", 1)[-1] if is_cron else None)


class RequestIdFilter(logging.Filter):
    """Attach the active request ID and organisation (or ``-``) to every log record."""

    def filter(self, record: logging.LogRecord) -> bool:
        record.request_id = current_request_id() or "-"
        record.organisation_id = current_organisation_id() or "-"
        job = _job_name.get()
        if job:
            record.job = job
        return True
