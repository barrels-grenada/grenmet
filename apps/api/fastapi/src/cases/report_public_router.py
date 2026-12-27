"""Reports without sign-in (ADR-0069 decisions 3 and 9, ADR-0025 zone ``public``).

``/cases/public/report-places/{code}``: anyone who holds a place's code (from its
printed label) may read what the form needs and send a report. No account is asked
for and none is looked at: nothing here depends on who is signed in.

Every reason the form cannot be used (unknown code, place off, reports off, suspended
organisation, programme not held) is the same 404. Order of work for a report: size of
the body, the hidden honeypot field, the fields, the limits, the place, Turnstile (no
transaction open), the photo stored, then one short transaction that reads the place
again and writes the report.
"""

import logging
from dataclasses import replace
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Path, Request, status
from fastapi.responses import JSONResponse
from starlette.datastructures import UploadFile
from starlette.requests import ClientDisconnect

from src.db_io import end_transaction
from src.dependencies import SessionDep
from src.exceptions import AppException, AppValidationError
from src.models import ApiError
from src.openapi_responses import BAD_REQUEST, NOT_FOUND, RateLimitedBody
from src.rate_limit import hit_within, limiter, opaque_visitor
from src.storage import service as storage
from src.turnstile import require_turnstile

from . import report_public
from .exceptions import PublicBodyError, PublicFormUsedError, PublicLimitError
from .report_schemas import PublicReportAccepted, PublicReportPlaceInfo

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/cases/public/report-places", tags=["cases"])

#: Only an upper bound: a code no place can have (wrong characters, too short) is the
#: same 404 as an unknown one and counts for the limit, not a 422 that tells the shape.
CodePath = Annotated[str, Path(max_length=128)]

#: Hidden form field: a person never fills it, a simple bot does.
HONEYPOT = "website"
#: The form's other parts, besides the fields of the report.
_PART_NAMES = {*report_public._FIELDS, "photo", "turnstile_token", HONEYPOT}
_MAX_FIELDS = len(_PART_NAMES) + 2

READ_LIMIT = "60/minute"
#: Before the bot check: attempts, passed or not.
MINUTE_LIMIT = "20/minute"
#: After the bot check: only what passed it (``hit_within``).
HOUR_LIMIT = "60/hour"
MAX_TOKEN_CHARS = 4096


async def bounded_body(request: Request) -> None:
    """Refuse an upload of unknown or too large size before any of it is read."""
    declared = request.headers.get("content-length")
    if declared is None:
        raise PublicBodyError(
            status.HTTP_411_LENGTH_REQUIRED, "The length of the request is required"
        )
    try:
        size = int(declared)
    except ValueError:
        raise PublicBodyError(
            status.HTTP_400_BAD_REQUEST, "Malformed request"
        ) from None
    if size < 0:
        raise PublicBodyError(status.HTTP_400_BAD_REQUEST, "Malformed request")
    if size > report_public.MAX_BODY_BYTES:
        raise PublicBodyError(
            status.HTTP_413_CONTENT_TOO_LARGE, "The request is too large"
        )


_RESPONSES: dict[int | str, dict[str, Any]] = {
    **BAD_REQUEST,
    **NOT_FOUND,
    411: {"model": ApiError, "description": "The length of the request is required"},
    413: {"model": ApiError, "description": "The request is too large"},
    409: {"model": ApiError, "description": "This form was sent already"},
    429: {"model": RateLimitedBody, "description": "Too many reports"},
    503: {"model": ApiError, "description": "The photo could not be saved"},
}

_FORM_BODY: dict[str, Any] = {
    # The named component is registered in src/main.py (the route reads the form
    # itself, so FastAPI has no body parameter to document).
    "requestBody": {
        "required": True,
        "content": {
            "multipart/form-data": {
                "schema": {"$ref": "#/components/schemas/PublicReportForm"}
            }
        },
    }
}


@router.get(
    "/{code}",
    operation_id="casesPublicReportPlaceInfo",
    response_model=PublicReportPlaceInfo,
    summary="Read what the report form needs",
    description=(
        "Public, no sign-in. Returns the organisation's and place's names, whether a "
        "name and contact are required, and whether a photo is taken. An unknown "
        "code, a place switched off, reports switched off, a suspended organisation "
        "and an organisation without the programme all give the same 404. At most 60 "
        "a minute per visitor."
    ),
    responses={**NOT_FOUND, 429: _RESPONSES[429]},
)
@limiter.limit(READ_LIMIT, scope="cases-public-report-read", key_func=opaque_visitor)
async def place_info(
    *, request: Request, session: SessionDep, code: CodePath
) -> PublicReportPlaceInfo:
    _ = request
    place = await report_public.find_place(session, code)
    return PublicReportPlaceInfo(
        organisation_name=place.organisation_name,
        place_name=place.place_name,
        name_required=place.name_required,
        photo_accepted=storage.storage_service.is_configured,
        contact_kept_months=place.kept_months,
    )


@router.post(
    "/{code}/reports",
    operation_id="casesPublicReportSend",
    response_model=PublicReportAccepted,
    status_code=status.HTTP_202_ACCEPTED,
    summary="Send a report without signing in",
    description=(
        "Public, no sign-in, multipart form: words (required, up to 5000 characters, "
        "plain text), where, when, anonymous, name, contact, photo (one picture) and "
        "turnstile_token. The words are a stranger's text: HTML is refused. A person "
        "who chose anonymous keeps no name or contact. The answer is only "
        "{received: true}. Turnstile is checked; each address may try 20 a minute, and "
        "60 an hour of those that passed the check (429). submission_id (required) "
        "makes a repeat of the same form answer the same and save once; the same id "
        "with another content or another photo is a 409. contact_kept_months (optional, 1 to 60) is the "
        "number the form showed. A photo that "
        "cannot be stored gives 503; send the report without it. "
        "The same 404 as the form's page for every unavailable place."
    ),
    openapi_extra=_FORM_BODY,
    responses=_RESPONSES,
    dependencies=[Depends(bounded_body)],
)
@limiter.limit(
    MINUTE_LIMIT, scope="cases-public-report-minute", key_func=opaque_visitor
)
async def send_report(*, request: Request, session: SessionDep, code: CodePath) -> Any:
    try:
        form = await request.form(
            max_files=1,
            max_fields=_MAX_FIELDS,
            max_part_size=report_public.MAX_FIELD_BYTES,
        )
    except ClientDisconnect:
        raise
    except Exception:
        raise AppValidationError("The form could not be read") from None
    try:
        # A filled honeypot gets the same answer and stores nothing.
        if str(form.get(HONEYPOT) or "").strip():
            return JSONResponse(
                PublicReportAccepted(received=True).model_dump(),
                status_code=status.HTTP_202_ACCEPTED,
            )
        text = {
            key: value
            for key, value in form.items()
            if isinstance(value, str) and key in report_public._FIELDS
        }
        submission = report_public.parse(text)
        token = form.get("turnstile_token")
        token = token if isinstance(token, str) else None
        if len(token or "") > MAX_TOKEN_CHARS:
            raise AppValidationError("The form could not be read")
        upload = form.get("photo")
        raw: bytes | None = None
        if isinstance(upload, UploadFile):
            raw = await upload.read(report_public.MAX_PHOTO_BYTES + 1)
            if len(raw) > report_public.MAX_PHOTO_BYTES:
                raise PublicBodyError(
                    status.HTTP_413_CONTENT_TOO_LARGE, "The photo is too large"
                )
            raw = raw or None
        if raw is not None:
            submission = replace(
                submission, photo_digest=report_public.photo_digest(raw)
            )
        # Decide everything from one place row, then check what the visitor claims.
        place = await report_public.find_place(session, code)
        name, contact = report_public.identity(
            submission, name_required=place.name_required
        )
        # A form sent twice (a second tap, a retry) gets the same answer and is saved
        # once; no bot check and no limit is spent on it. The same id with another
        # content goes the normal way and is refused after it.
        earlier = await report_public.find_submission(
            session, place.place_id, submission.submission_id
        )
        if earlier is not None and report_public.same_content(
            earlier, submission, name=name, contact=contact
        ):
            return PublicReportAccepted(received=True)
        # No transaction is open while Cloudflare is asked.
        await end_transaction(session)
        try:
            await require_turnstile(request, token, session=session)
            # The hour counts only what passed the bot check, so a flood of refused
            # attempts cannot use up a visitor's hour.
            if not await hit_within(
                HOUR_LIMIT, "cases-public-report-hour", opaque_visitor(request)
            ):
                raise PublicLimitError
        except AppException:
            # Two taps at the same moment: the first used the token, so the second is
            # refused. If the same form was saved meanwhile, it is answered as saved.
            meanwhile = await report_public.find_submission(
                session, place.place_id, submission.submission_id
            )
            if meanwhile is not None and report_public.same_content(
                meanwhile, submission, name=name, contact=contact
            ):
                return PublicReportAccepted(received=True)
            raise
        if earlier is not None:
            raise PublicFormUsedError
        stored = None
        if raw is not None:
            stored = await report_public.store_photo(place.organisation_id, raw)
        committing = False
        try:
            # One short transaction. The place and settings are read again: a code
            # switched off meanwhile gives the same 404 and the photo goes.
            fresh = await report_public.find_place(session, code)
            name, contact = report_public.identity(
                submission, name_required=fresh.name_required
            )
            saved = await report_public.save_report(
                session,
                place=fresh,
                submission=submission,
                name=name,
                contact=contact,
                photo=stored,
            )
            if saved is report_public.Saved.NEW:
                committing = True
                await session.commit()
            else:
                # The same form arrived at once from two sides: one is kept.
                await session.rollback()
                if stored is not None:
                    await report_public.discard_photo(
                        session, stored, organisation_id=fresh.organisation_id
                    )
        except BaseException:
            await session.rollback()
            # A commit that fails may have saved the report all the same.
            if stored is not None and (
                not committing
                or await report_public.photo_is_free(
                    place_id=place.place_id,
                    submission_id=submission.submission_id,
                    upload_id=stored.upload_id,
                )
            ):
                await report_public.discard_photo(
                    session, stored, organisation_id=place.organisation_id
                )
            raise
        if saved is report_public.Saved.OTHER:
            raise PublicFormUsedError
    finally:
        await form.close()
    return PublicReportAccepted(received=True)
