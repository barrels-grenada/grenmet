"""Run an encoder so that an unexpected failure is a stored error, never a 500.

The register's acceptance and send paths call the IWXXM and BUFR encoders. A bug or an
environment problem inside an encoder must not fail the request: the failure is logged
(the log names the encoder and carries no observation values) and the caller stores or
returns the encoder's failed record instead.
"""

import logging
from collections.abc import Callable
from datetime import datetime
from typing import Any

from fastapi.concurrency import run_in_threadpool

from . import derive, rules
from .encoders import bufr, encode, iwxxm
from .encoders.iwxxm import ReportKind
from .schemas import SynopDecoded, SynopWorkbook

logger = logging.getLogger(__name__)

ENCODER_FAILED = "encoder failed unexpectedly; see the server log"


def decode_row(
    body: dict[str, Any], station: derive.PressureSettings | None
) -> tuple[SynopWorkbook, SynopDecoded]:
    """The workbook of a stored body and its decoded SI values (the encoders' only input).

    The one place the encoders' callers run ``rules.validate_synop``; the encoders never
    import ``rules`` (#3003).
    """
    workbook = encode.workbook_from_body(body)
    _issues, decoded = rules.validate_synop(workbook, station, None, recompute=False)
    return workbook, decoded


def iwxxm_record_for_row(
    *,
    body: dict[str, Any],
    station: derive.PressureSettings | None,
    observed_at: datetime,
    aerodrome_icao: str,
    correction: bool,
    kind: ReportKind = "METAR",
) -> dict[str, Any]:
    """The stored ``iwxxm`` record for a saved SYNOP body (CPU-bound; run it off the loop)."""
    workbook, decoded = decode_row(body, station)
    return iwxxm.record_for_row(
        workbook=workbook,
        decoded=decoded,
        observed_at=observed_at,
        aerodrome_icao=aerodrome_icao,
        correction=correction,
        kind=kind,
    )


def bufr_record_for_row(
    *,
    body: dict[str, Any],
    station: derive.PressureSettings | None,
    observed_at: datetime,
) -> dict[str, Any]:
    """The stored ``bufr`` record for a saved SYNOP body (CPU-bound; run it off the loop)."""
    workbook, decoded = decode_row(body, station)
    return bufr.record_for_row(
        workbook=workbook, decoded=decoded, observed_at=observed_at
    )


async def run_encoder(
    label: str,
    encoder: Callable[..., dict[str, Any]],
    failed: dict[str, Any],
    **kwargs: Any,
) -> dict[str, Any]:
    """The encoder's record, run in a thread; ``failed`` when it raises anything."""
    try:
        return await run_in_threadpool(encoder, **kwargs)
    except Exception:
        logger.exception("eRegister %s encoder failed; stored as an error", label)
        return failed
