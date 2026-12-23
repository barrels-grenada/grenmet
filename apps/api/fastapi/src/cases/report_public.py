"""Reports without sign-in (ADR-0069 decisions 3 and 9, issue #1878).

Anyone who scans a place's printed label may send a report. The form is public and takes
no account: nothing here reads who is signed in. What is kept is the words, where
exactly, when, and a name and contact only when the person gave them; never a network
address, a browser text or an account id. The report waits "to sort" (``report_sorting``)
and is never a case by itself.

Order of work in the route: body size, honeypot, fields, limits, the place (one query,
every refusal one and the same 404), Turnstile with no transaction open, the photo
stored, then one short transaction that reads the place again and writes the report.
"""

import logging
import re
import unicodedata
import uuid
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

from botocore.exceptions import BotoCoreError, ClientError
from fastapi.concurrency import run_in_threadpool
from pydantic import ValidationError
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from src.exceptions import AppValidationError
from src.organisations import entitlements
from src.organisations.models import (
    OrganisationApp,
    OrganisationStatus,
    PlatformOrganisation,
)
from src.storage import image_metadata, uploads
from src.storage import service as storage
from src.storage.models import OrgUpload, UploadStatus
from src.utils.datetime import utc_now

from . import report_alerts
from .exceptions import PublicNotAvailableError, PublicPhotoUnavailableError
from .hazard_models import PublicReport, ReportPlace, ReportSettings
from .report_places import DEFAULT_KEPT_MONTHS
from .report_schemas import PublicReportInput
from .service import naive_utc

logger = logging.getLogger(__name__)

PHOTO_PURPOSE = "safety-report-photo"
#: The photo: bounded before it is read (see ``MAX_BODY_BYTES``) and again as read.
MAX_PHOTO_BYTES = uploads.PURPOSES[PHOTO_PURPOSE].max_bytes
#: The whole body: the photo, and room for the fields and the multipart framing.
MAX_BODY_BYTES = MAX_PHOTO_BYTES + 128 * 1024
#: The largest text field a form part may hold.
MAX_FIELD_BYTES = 64 * 1024
#: The longest the form's time may lie in the future (clock differences).
FUTURE_SLACK = timedelta(minutes=5)
#: A place that saves more reports than this in one clock hour tells the people who sort
#: (once for the place and the hour). It never stops anybody from reporting.
PLACE_BUSY_AFTER = 60
#: Earliest time the form's "when" may name.
EARLIEST_WHEN = datetime(2000, 1, 1, tzinfo=UTC).replace(tzinfo=None)

# Where a tag could start. One search, then one look for a closing ">" after it, so the
# time stays linear in the length of the text.
_TAG_START = re.compile(r"<[/\s]*[A-Za-z!?]")
_EMAIL = re.compile(r"^[^@\s<>]{1,64}@[^@\s<>]{1,190}\.[^@\s<>.]{2,}$")
_PHONE = re.compile(r"^\+?[0-9][0-9 ()\-.]{5,29}$")
_FIELDS = ("words", "where", "when", "anonymous", "name", "contact", "submission_id")


@dataclass(frozen=True)
class Submission:
    words: str
    where: str | None
    when: datetime | None
    anonymous: bool
    name: str | None
    contact: str | None
    submission_id: uuid.UUID | None = None


@dataclass(frozen=True)
class PlaceView:
    """Everything the form decides from one row of one query."""

    place_id: str
    organisation_id: str
    programme: str
    place_name: str
    organisation_name: str
    name_required: bool
    #: Months name, contact and photo are kept after sorting, as told on the form.
    kept_months: int


def looks_like_html(text: str) -> bool:
    start = _TAG_START.search(text)
    return start is not None and ">" in text[start.end() :]


def plain_text(value: str, field: str, *, limit: int, multiline: bool) -> str:
    """Text of a stranger: normalised, control characters removed, trimmed, bounded, and
    refused when it looks like HTML. It is stored and shown as plain text only."""
    text = unicodedata.normalize("NFC", value)
    allowed = "\n\t" if multiline else ""
    text = "".join(
        ch for ch in text if ch in allowed or unicodedata.category(ch)[0] != "C"
    ).strip()
    if len(text) > limit:
        raise AppValidationError(f"The field {field} is too long")
    if looks_like_html(text):
        raise AppValidationError(f"The field {field} must be plain text, no HTML")
    return text


def _optional(value: str | None, field: str, *, limit: int) -> str | None:
    if value is None:
        return None
    return plain_text(value, field, limit=limit, multiline=False) or None


def parse(fields: Mapping[str, str]) -> Submission:
    """The form's text fields. Every refusal names the field, never repeats its value."""
    try:
        raw = PublicReportInput.model_validate(
            {key: fields[key] for key in _FIELDS if key in fields}
        )
    except ValidationError as error:
        names = sorted({str(item["loc"][0]) for item in error.errors() if item["loc"]})
        raise AppValidationError(
            "Check these fields: " + ", ".join(names or ["form"])
        ) from None
    words = plain_text(raw.words, "words", limit=5000, multiline=True)
    if not words:
        raise AppValidationError("Say what you saw in the field words")
    when = None
    if raw.when is not None:
        try:
            when = naive_utc(raw.when)
        except OverflowError, ValueError:
            raise AppValidationError("The field when is not a usable time") from None
        if when < EARLIEST_WHEN:
            raise AppValidationError("The field when is too long ago")
        if when > naive_utc(utc_now()) + FUTURE_SLACK:
            raise AppValidationError("The field when cannot be in the future")
    contact = _optional(raw.contact, "contact", limit=200)
    if contact is not None and not (
        _EMAIL.fullmatch(contact) or _PHONE.fullmatch(contact)
    ):
        raise AppValidationError("The field contact must be an email or a phone number")
    return Submission(
        words=words,
        where=_optional(raw.where, "where", limit=200),
        when=when,
        anonymous=raw.anonymous,
        name=_optional(raw.name, "name", limit=120),
        contact=contact,
        submission_id=raw.submission_id,
    )


def identity(
    submission: Submission, *, name_required: bool
) -> tuple[str | None, str | None]:
    """The name and contact to keep. A person who stays anonymous keeps none, even if
    they typed one: it is dropped, not stored. Otherwise both are required."""
    if submission.anonymous:
        if name_required:
            raise AppValidationError("A name and a contact are needed")
        return None, None
    if submission.name is None or submission.contact is None:
        raise AppValidationError("A name and a contact are needed")
    return submission.name, submission.contact


async def find_place(session: AsyncSession, code: str) -> PlaceView:
    """One query reads the place, its organisation, the settings and the entitlement.
    Every reason the form cannot be used is the same ``PublicNotAvailableError``, decided
    from this one row, so no refusal costs visibly more work than another."""
    row = (
        await session.execute(
            select(
                ReportPlace.id,
                ReportPlace.organisation_id,
                ReportPlace.programme,
                ReportPlace.name,
                ReportPlace.is_active,
                PlatformOrganisation.name.label("organisation_name"),
                PlatformOrganisation.status.label("organisation_status"),
                ReportSettings.allow_public,
                ReportSettings.allow_anonymous,
                ReportSettings.contact_kept_months,
                OrganisationApp.enabled.label("entitled"),
            )
            .join(
                PlatformOrganisation,
                PlatformOrganisation.id == ReportPlace.organisation_id,
            )
            .outerjoin(
                ReportSettings,
                (ReportSettings.organisation_id == ReportPlace.organisation_id)
                & (ReportSettings.programme == ReportPlace.programme),
            )
            .outerjoin(
                OrganisationApp,
                (OrganisationApp.organisation_id == ReportPlace.organisation_id)
                & (OrganisationApp.app_key == ReportPlace.programme),
            )
            .where(ReportPlace.code == code)
        )
    ).first()
    usable = (
        row is not None
        and row.is_active is True
        and row.organisation_status == OrganisationStatus.ACTIVE.value
        and row.allow_public is True
        and row.entitled is True
        and row.programme in entitlements.PRODUCTS
    )
    if row is None or not usable:
        raise PublicNotAvailableError()
    return PlaceView(
        place_id=row.id,
        organisation_id=row.organisation_id,
        programme=row.programme,
        place_name=row.name,
        organisation_name=row.organisation_name,
        name_required=not bool(row.allow_anonymous),
        kept_months=row.contact_kept_months or DEFAULT_KEPT_MONTHS,
    )


_SIGNATURES = ("image/jpeg", "image/png", "image/webp")


def _clean_photo(raw: bytes) -> tuple[bytes, str]:
    """Decode and write the picture anew, so place and camera data are gone. The type is
    read from the content, never from what the sender claimed."""
    content_type = next(
        (t for t in _SIGNATURES if image_metadata.has_type_signature(raw, t)), None
    )
    if content_type is None:
        raise AppValidationError("The photo must be a JPEG, PNG or WebP picture")
    try:
        clean = image_metadata.strip_metadata(
            raw,
            content_type,
            max_pixels=uploads.PURPOSES[PHOTO_PURPOSE].max_pixels,
        )
    except image_metadata.ImageRejectedError as error:
        raise AppValidationError(f"The photo cannot be used: {error}") from None
    return clean, content_type


@dataclass(frozen=True)
class StoredPhoto:
    upload_id: uuid.UUID
    key: str
    content_type: str
    size: int


async def store_photo(organisation_id: str, raw: bytes) -> StoredPhoto:
    """Check, re-encode and store the photo. Called only after Turnstile passed and the
    fields were valid, with no transaction open."""
    clean, content_type = await run_in_threadpool(_clean_photo, raw)
    upload_id, key = uploads.object_key(
        organisation_id, "safety", PHOTO_PURPOSE, uploads.IMAGE_TYPES[content_type]
    )
    try:
        await run_in_threadpool(
            storage.storage_service.put_object, key, clean, content_type=content_type
        )
    except BotoCoreError, ClientError, storage.StorageNotConfiguredError:
        raise PublicPhotoUnavailableError() from None
    return StoredPhoto(upload_id, key, content_type, len(clean))


async def discard_photo(photo: StoredPhoto) -> None:
    """Best effort: a report that was not saved leaves no file behind."""
    try:
        await run_in_threadpool(storage.storage_service.delete_object, photo.key)
    except BotoCoreError, ClientError:
        logger.warning(
            "Could not delete a photo of an unsaved report", extra={"area": "cases"}
        )


async def save_report(
    session: AsyncSession,
    *,
    place: PlaceView,
    submission: Submission,
    name: str | None,
    contact: str | None,
    photo: StoredPhoto | None,
) -> bool:
    """Write the report (and the photo's row) in the caller's short transaction. False
    when the same ``submission_id`` was already saved for this place: nothing is written
    and the caller treats it as done. The number saved never stops anybody; the 61st in a
    clock hour only tells the people who sort, once for the place and the hour."""
    now = utc_now()
    if submission.submission_id is not None and await submission_known(
        session, place.place_id, submission.submission_id
    ):
        return False
    if photo is not None:
        session.add(
            OrgUpload(
                id=photo.upload_id,
                organisation_id=place.organisation_id,
                app="safety",
                purpose=PHOTO_PURPOSE,
                object_key=photo.key,
                content_type=photo.content_type,
                size_bytes=photo.size,
                status=UploadStatus.COMPLETE.value,
                created_by_user_id=None,
                created_at=now,
                expires_at=now,
                completed_at=now,
            )
        )
        await session.flush()
    report = PublicReport(
        organisation_id=place.organisation_id,
        programme=place.programme,
        place_id=place.place_id,
        words=submission.words,
        where_detail=submission.where,
        occurred_at=submission.when,
        reporter_name=name,
        reporter_contact=contact,
        photo_file_id=photo.upload_id if photo else None,
        contact_kept_months=place.kept_months,
        submission_id=submission.submission_id,
    )
    try:
        # A savepoint: two presses at the same moment meet at the unique rule, and the
        # second one is "already saved", not an error.
        async with session.begin_nested():
            session.add(report)
            await session.flush()
    except IntegrityError:
        if submission.submission_id is not None and await submission_known(
            session, place.place_id, submission.submission_id
        ):
            return False
        raise
    # The bells are the worker's work: messages written with the report.
    await report_alerts.enqueue_arrival(session, report)
    hour = naive_utc(now).replace(minute=0, second=0, microsecond=0)
    in_hour = await session.scalar(
        select(func.count())
        .select_from(PublicReport)
        .where(PublicReport.place_id == place.place_id, PublicReport.created_at >= hour)
    )
    if int(in_hour or 0) > PLACE_BUSY_AFTER:
        await report_alerts.enqueue_place_busy(session, report, hour)
    return True


async def submission_known(
    session: AsyncSession, place_id: str, submission_id: uuid.UUID
) -> bool:
    """Was a report with this id already saved for this place?"""
    found = await session.scalar(
        select(PublicReport.id).where(
            PublicReport.place_id == place_id,
            PublicReport.submission_id == submission_id,
        )
    )
    return found is not None
