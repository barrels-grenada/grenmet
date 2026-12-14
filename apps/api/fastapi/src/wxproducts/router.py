import logging
from collections import OrderedDict
from datetime import UTC, date, datetime
from functools import partial
from typing import Annotated, Any, get_args
from uuid import UUID, uuid4

from fastapi import APIRouter, Query, Request, Response, status
from fastapi.responses import JSONResponse, StreamingResponse
from pydantic import TypeAdapter, ValidationError
from sqlalchemy.exc import SQLAlchemyError
from starlette.concurrency import run_in_threadpool

from src.audit import exports as audit_exports
from src.auth.policy import require_permission
from src.dependencies import SessionDep
from src.exceptions import AppException, NotFoundError
from src.openapi_responses import RateLimitedBody
from src.rate_limit import account_address, limiter
from src.streaming import release_before_streaming
from src.utils import export_stream
from src.utils.pdf_response import pdf_response
from src.utils.query_types import SqlDatetime, SqlText

from . import (
    advisories,
    aviation_rules,
    export,
    forecast,
    forecast_pdf,
    guidance,
    pdf,
    service,
    tropical_systems,
    validation,
)
from .dependencies import (
    AdvisorySessionDep,
    AuthorDep,
    AuthoringSessionDep,
    WxProductsSessionDep,
)
from .exceptions import ProductValidationError, WeatherUnavailable
from .filenames import product_pdf_filename
from .models import AviationDraft, TropicalSystem, TropicalSystemEntry
from .observation_service import list_observations
from .observations import ObservationKind, ObservationList
from .schemas import (
    AuthoredProducts,
    AuthoringError,
    AviationDraftList,
    AviationDraftRead,
    AviationDraftWrite,
    AviationHistory,
    AviationKind,
    AviationRevisionRead,
    AviationValidationRequest,
    AviationValidationResponse,
    IssuedProducts,
    ProductFeedError,
    ProductHistory,
    ProductHistoryEntry,
    ProductKind,
    ProductPreview,
    ProductPreviewBody,
    ProductWriteBody,
    PublicForecast,
    PublicProductDetail,
    PublicPublishedProduct,
    PublishedProducts,
    SectorOutlook,
    StoredProduct,
    StoredProductAdapter,
    TropicalSystemCreate,
    TropicalSystemEntryRead,
    TropicalSystemHistory,
    TropicalSystemList,
    TropicalSystemPublic,
    TropicalSystemPublicEntry,
    TropicalSystemPublicHistory,
    TropicalSystemPublicList,
    TropicalSystemRead,
    TropicalSystemStatus,
    TropicalSystemUpdate,
    values_as_dict,
)

router = APIRouter()
logger = logging.getLogger(__name__)
NO_STORE = {"Cache-Control": "no-store"}


@router.get(
    "/wxproducts/observations",
    response_model=ObservationList,
    summary="List time-aligned meteorological observations",
    description=(
        "Read-only compatibility view for SYNOP, METAR and SPECI. "
        "Original payloads and representation provenance are preserved."
    ),
    tags=["wxproducts"],
    responses={401: {"model": AuthoringError}, 403: {"model": AuthoringError}},
)
async def load_observations(
    *,
    _author: AuthorDep,
    session: AuthoringSessionDep,
    response: Response,
    kind: ObservationKind,
    station: Annotated[SqlText | None, Query(min_length=1, max_length=32)] = None,
    start: SqlDatetime | None = None,
    end: SqlDatetime | None = None,
    limit: Annotated[int, Query(ge=1, le=500)] = 100,
) -> ObservationList:
    response.headers.update(NO_STORE)
    # AuthorDep authenticates staff access; observation ownership remains in SURFACE.
    rows = await list_observations(
        session, kind=kind, station=station, start=start, end=end, limit=limit
    )
    return ObservationList(observations=rows)


@router.get(
    "/wxproducts/public/products",
    response_model=PublishedProducts,
    status_code=status.HTTP_200_OK,
    summary="List current published weather products",
    description="Anonymous feed of published snapshots, excluding drafts and expired products.",
    tags=["wxproducts"],
    responses={400: {"model": ProductFeedError}, 503: {"model": ProductFeedError}},
)
async def list_public_products(
    *, session: WxProductsSessionDep, response: Response, kind: str | None = None
) -> PublishedProducts | JSONResponse:
    response.headers.update(NO_STORE)
    if kind and kind not in get_args(ProductKind):
        return JSONResponse(
            {"error": "Unknown product type"}, status_code=400, headers=NO_STORE
        )
    if session is not None:
        try:
            selected = TypeAdapter(ProductKind).validate_python(kind) if kind else None
            products = await service.list_published_products(session, selected)
            return PublishedProducts(
                products=[
                    PublicPublishedProduct.model_validate(
                        product.model_dump(mode="json", exclude_none=True)
                    )
                    for product in products
                ]
            )
        except SQLAlchemyError, OSError, TimeoutError, ValidationError:
            logger.warning("Weather product feed unavailable")
    return JSONResponse(
        {"error": "Product information is unavailable"},
        status_code=503,
        headers=NO_STORE,
    )


@router.get(
    "/wxproducts/public/products/{product_id}",
    response_model=PublicProductDetail,
    status_code=status.HTTP_200_OK,
    summary="Get one published weather product",
    description="Anonymous read of one published snapshot for editorial links. Stays readable after it expires (`current` is false); withdrawn or unknown products are 404.",
    tags=["wxproducts"],
    responses={404: {"model": ProductFeedError}, 503: {"model": ProductFeedError}},
)
async def get_public_product(
    *, session: WxProductsSessionDep, response: Response, product_id: UUID
) -> PublicProductDetail | JSONResponse:
    response.headers.update(NO_STORE)
    if session is not None:
        try:
            found = await service.get_published_product(session, product_id)
        except SQLAlchemyError, OSError, TimeoutError:
            logger.warning("Weather product unavailable")
        else:
            if found is None:
                return JSONResponse(
                    {"error": "Product not found"}, status_code=404, headers=NO_STORE
                )
            product, current = found
            return PublicProductDetail.model_validate(
                {
                    **product.model_dump(mode="json", exclude_none=True),
                    "current": current,
                }
            )
    return JSONResponse(
        {"error": "Product information is unavailable"},
        status_code=503,
        headers=NO_STORE,
    )


# Rendered public PDFs by (product, published revision). A revision's content
# never changes, so a hit is always correct; the bound keeps memory small and
# stops repeated anonymous requests from re-rendering the same sheet.
PUBLIC_PDF_CACHE_SIZE = 32
_public_pdfs: OrderedDict[tuple[UUID, int], tuple[bytes, str]] = OrderedDict()


def _cached_public_pdf(key: tuple[UUID, int]) -> tuple[bytes, str] | None:
    hit = _public_pdfs.get(key)
    if hit is not None:
        _public_pdfs.move_to_end(key)
    return hit


def _remember_public_pdf(key: tuple[UUID, int], value: tuple[bytes, str]) -> None:
    _public_pdfs[key] = value
    _public_pdfs.move_to_end(key)
    while len(_public_pdfs) > PUBLIC_PDF_CACHE_SIZE:
        _public_pdfs.popitem(last=False)


@router.get(
    "/wxproducts/public/products/{product_id}/pdf",
    response_class=Response,
    status_code=status.HTTP_200_OK,
    summary="Download a published weather product as PDF",
    description="Anonymous PDF of the product's published revision, the same sheet GMS issued, for its permanent page and feed entry. Stays available after the product expires; withdrawn or unknown products are 404. The rendered sheet is reused for repeat requests of the same published revision.",
    tags=["wxproducts"],
    responses={
        200: {
            "headers": {
                "Content-Disposition": {
                    "description": "Inline, with a human, dated file name (ASCII filename plus RFC 6266 filename*).",
                    "schema": {"type": "string"},
                }
            },
            "content": {
                "application/pdf": {"schema": {"type": "string", "format": "binary"}}
            },
        },
        404: {"model": ProductFeedError},
        503: {"model": ProductFeedError},
    },
)
async def public_product_pdf(
    *, session: WxProductsSessionDep, product_id: UUID
) -> Response:
    unavailable = JSONResponse(
        {"error": "Product information is unavailable"},
        status_code=503,
        headers=NO_STORE,
    )
    if session is None:
        return unavailable
    try:
        found = await service.get_published_product(session, product_id)
        if found is None:
            return JSONResponse(
                {"error": "Product not found"}, status_code=404, headers=NO_STORE
            )
        published, _current = found
        key = (product_id, published.revision)
        cached = _cached_public_pdf(key)
        if cached is not None:
            return pdf_response(cached[0], cached[1], "inline")
        source = await service.pdf_source(session, product_id, published.revision, None)
        content = await run_in_threadpool(
            pdf.render_product_pdf,
            source,
            graphic_images=await guidance.images(source.guidance),
        )
    except NotFoundError:
        return JSONResponse(
            {"error": "Product not found"}, status_code=404, headers=NO_STORE
        )
    except SQLAlchemyError, OSError, TimeoutError:
        logger.warning("Weather product PDF unavailable")
        return unavailable
    filename = product_pdf_filename(
        source.kind,
        values_as_dict(source.values),
        recorded_at=source.recorded_at,
        revision=None,
    )
    _remember_public_pdf(key, (content, filename))
    return pdf_response(content, filename, "inline")


@router.get(
    "/wxproducts/public/issued-products",
    response_model=IssuedProducts,
    status_code=status.HTTP_200_OK,
    summary="List recently issued weather products",
    description="Anonymous list of the most recently published products, newest first, including expired ones (`current` says which are in force), for the public archive and RSS feed. Withdrawn products are not listed.",
    tags=["wxproducts"],
    responses={503: {"model": ProductFeedError}},
)
async def list_issued_products(
    *,
    session: WxProductsSessionDep,
    response: Response,
    limit: Annotated[int, Query(ge=1, le=50)] = 20,
) -> IssuedProducts | JSONResponse:
    response.headers.update(NO_STORE)
    if session is not None:
        try:
            issued = await service.list_issued_products(session, limit=limit)
            return IssuedProducts(
                products=[
                    PublicProductDetail.model_validate(
                        {
                            **product.model_dump(mode="json", exclude_none=True),
                            "current": current,
                        }
                    )
                    for product, current in issued
                ]
            )
        except SQLAlchemyError, OSError, TimeoutError, ValidationError:
            logger.warning("Issued weather products unavailable")
    return JSONResponse(
        {"error": "Product information is unavailable"},
        status_code=503,
        headers=NO_STORE,
    )


@router.get(
    "/wxproducts/products",
    response_model=AuthoredProducts,
    status_code=200,
    summary="Load saved weather products",
    description="Page through all saved products the author may access, newest update first. Optionally filter by kind or issue date (including undated drafts).",
    tags=["wxproducts"],
    responses={
        401: {"model": AuthoringError, "description": "Sign-in required"},
        403: {"model": AuthoringError, "description": "Product access denied"},
        503: {"model": AuthoringError, "description": "Weather database unavailable"},
    },
)
async def load_products(
    *,
    author: AuthorDep,
    session: AuthoringSessionDep,
    response: Response,
    kind: ProductKind | None = None,
    issue_date: date | None = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 100,
    offset: Annotated[int, Query(ge=0, le=100000)] = 0,
) -> AuthoredProducts:
    response.headers.update(NO_STORE)
    if kind is not None:
        author.require_kind(kind)
    try:
        products = await service.list_authored(
            session,
            kind,
            issue_date,
            allowed_kinds=author.allowed_kinds,
            limit=limit,
            offset=offset,
        )
        return AuthoredProducts(
            products=[StoredProductAdapter.validate_python(row) for row in products]
        )
    except SQLAlchemyError, OSError, TimeoutError:
        raise WeatherUnavailable()


@router.post(
    "/wxproducts/products",
    response_model=StoredProduct,
    status_code=200,
    summary="Save, publish or withdraw a weather product",
    description="Checks live product access and expected revision; commits the product and actor history atomically.",
    tags=["wxproducts"],
    responses={
        401: {"model": AuthoringError, "description": "Sign-in required"},
        403: {"model": AuthoringError, "description": "Product access denied"},
        409: {"model": AuthoringError, "description": "Revision conflict"},
        422: {"model": AuthoringError, "description": "Invalid product"},
        503: {"model": AuthoringError, "description": "Weather database unavailable"},
    },
)
async def save_product(
    *,
    author: AuthorDep,
    session: AuthoringSessionDep,
    cap_session: AdvisorySessionDep,
    response: Response,
    payload: ProductWriteBody,
) -> StoredProduct:
    response.headers.update(NO_STORE)
    body = payload.root
    author.require_kind(body.kind)
    if body.action != "withdraw":
        body.guidance = await guidance.validate(body.guidance)
    snapshot = (
        await advisories.snapshot(cap_session, session)
        if body.kind in validation.ADVISORY_KINDS and body.action != "withdraw"
        else None
    )
    try:
        product = await service.write_product(
            session, body, author.user, advisories=snapshot
        )
        return StoredProductAdapter.validate_python(product)
    except SQLAlchemyError, OSError, TimeoutError:
        raise WeatherUnavailable()


@router.get(
    "/wxproducts/products/{product_id}/history",
    response_model=ProductHistory,
    status_code=200,
    summary="Load weather product history",
    description="Returns up to 100 latest revisions for products the actor may author; never returns stored revision content.",
    tags=["wxproducts"],
    responses={
        401: {"model": AuthoringError, "description": "Sign-in required"},
        403: {"model": AuthoringError, "description": "Product access denied"},
        503: {"model": AuthoringError, "description": "Weather database unavailable"},
    },
)
async def load_history(
    *,
    author: AuthorDep,
    session: AuthoringSessionDep,
    response: Response,
    product_id: UUID,
) -> ProductHistory:
    response.headers.update(NO_STORE)
    try:
        rows = await service.history(session, product_id, author.allowed_kinds)
        return ProductHistory(
            history=[ProductHistoryEntry.model_validate(row) for row in rows]
        )
    except SQLAlchemyError, OSError, TimeoutError:
        raise WeatherUnavailable()


@router.get(
    "/wxproducts/public/sector-outlook",
    response_model=SectorOutlook,
    status_code=200,
    summary="Alerts and warnings for the coming days, by sector",
    description=(
        "GMS alerts and CAP warnings in force from today for the requested number of "
        "days, each with the sectors it affects. An item with no sectors affects "
        "everyone. `complete` is false when a source could not be read."
    ),
    tags=["wxproducts"],
)
async def public_sector_outlook(
    *,
    cap_session: AdvisorySessionDep,
    weather_session: WxProductsSessionDep,
    response: Response,
    days: Annotated[int, Query(ge=1, le=14)] = 7,
) -> SectorOutlook:
    response.headers.update(NO_STORE)
    return await advisories.sector_outlook(
        cap_session, weather_session, now=datetime.now(UTC), days=days
    )


@router.get(
    "/wxproducts/public/forecast",
    response_model=PublicForecast,
    status_code=200,
    summary="Select the public forecast periods",
    description="Five forecast periods selected using the server clock, with source revisions and explicit UTC validity times.",
    tags=["wxproducts"],
    responses={503: {"model": ProductFeedError}},
)
async def public_forecast(
    *, session: WxProductsSessionDep, response: Response
) -> PublicForecast | JSONResponse:
    response.headers.update(NO_STORE)
    if session is not None:
        try:
            return await forecast.load_forecast(session, datetime.now(UTC))
        except SQLAlchemyError, OSError, TimeoutError, ValidationError:
            logger.warning("Public forecast unavailable")
    return JSONResponse(
        {"error": "Forecast information is unavailable"},
        status_code=503,
        headers=NO_STORE,
    )


def aviation_view(row: AviationDraft, names: dict[str, str]) -> AviationDraftRead:
    return AviationDraftRead(
        **row.content,
        id=row.id,
        revision=row.revision,
        actor_id=row.actor_id,
        actor_name=names[row.actor_id],
        updated_at=row.updated_at,
    )


@router.get(
    "/wxproducts/aviation/drafts",
    response_model=AviationDraftList,
    tags=["wxproducts"],
    responses={403: {"model": AuthoringError}, 503: {"model": AuthoringError}},
    summary="List aviation drafts",
    description="Returns aviation product drafts for the requested product kind and station. Authoring access is required.",
)
async def load_aviation_drafts(
    *,
    author: AuthorDep,
    session: AuthoringSessionDep,
    response: Response,
    kind: AviationKind,
    station: Annotated[str, Query(pattern=r"^[A-Z]{4}$")],
) -> AviationDraftList:
    response.headers.update(NO_STORE)
    author.require_kind("aviation")
    try:
        rows = await service.list_aviation_drafts(session, kind, station)
        names = await service.aviation_draft_names(rows)
        return AviationDraftList(drafts=[aviation_view(row, names) for row in rows])
    except SQLAlchemyError, OSError, TimeoutError:
        raise WeatherUnavailable()


@router.post(
    "/wxproducts/aviation/drafts",
    response_model=AviationDraftRead,
    tags=["wxproducts"],
    responses={
        403: {"model": AuthoringError},
        409: {"model": AuthoringError},
        503: {"model": AuthoringError},
    },
    summary="Save an aviation draft",
    description="Creates or updates an aviation product draft for the requested station and product kind.",
)
async def save_aviation_draft(
    *,
    author: AuthorDep,
    session: AuthoringSessionDep,
    response: Response,
    body: AviationDraftWrite,
) -> AviationDraftRead:
    response.headers.update(NO_STORE)
    author.require_kind("aviation")
    try:
        row = await service.save_aviation_draft(session, body, author.user)
        return aviation_view(row, await service.aviation_draft_names([row]))
    except SQLAlchemyError, OSError, TimeoutError:
        raise WeatherUnavailable()


@router.post(
    "/wxproducts/aviation/drafts/validate",
    response_model=AviationValidationResponse,
    tags=["wxproducts"],
    responses={403: {"model": AuthoringError}},
    summary="Validate a coded METAR, SPECI or TAF",
    description=(
        "Checks the coded text against WMO-No. 306 FM 15/16/51 and ICAO Annex 3 "
        "coding rules. Findings are advisory: errors are code violations, warnings "
        "are reporting practice. Nothing is saved, issued or transmitted."
    ),
)
async def validate_aviation_message(
    *,
    author: AuthorDep,
    response: Response,
    body: AviationValidationRequest,
) -> AviationValidationResponse:
    response.headers.update(NO_STORE)
    author.require_kind("aviation")
    issues = aviation_rules.validate_aviation(
        body.kind,
        body.station,
        body.message,
        observed_at=body.observed_at,
        issued_at=body.issued_at,
        valid_from=body.valid_from,
        valid_to=body.valid_to,
        previous_message=body.previous_message,
    )
    return AviationValidationResponse(
        valid=not any(issue.severity == "error" for issue in issues), issues=issues
    )


@router.get(
    "/wxproducts/aviation/drafts/{draft_id}/history",
    response_model=AviationHistory,
    tags=["wxproducts"],
    responses={403: {"model": AuthoringError}, 503: {"model": AuthoringError}},
    summary="List aviation draft history",
    description="Returns the recorded revisions of an aviation product draft in revision order.",
)
async def load_aviation_history(
    *,
    author: AuthorDep,
    session: AuthoringSessionDep,
    response: Response,
    draft_id: UUID,
) -> AviationHistory:
    response.headers.update(NO_STORE)
    author.require_kind("aviation")
    try:
        rows = await service.aviation_history(session, draft_id)
        return AviationHistory(
            revisions=[
                AviationRevisionRead(
                    **row.content,
                    revision=row.revision,
                    actor_id=row.actor_id,
                    actor_name=row.actor_name,
                    recorded_at=row.recorded_at,
                )
                for row in rows
            ]
        )
    except SQLAlchemyError, OSError, TimeoutError:
        raise WeatherUnavailable()


@router.post(
    "/wxproducts/products/preview",
    response_model=ProductPreview,
    status_code=200,
    summary="Validate and preview a weather product",
    description="Normalizes the schedule and checks publication content without saving. Publication still requires review and revalidation.",
    tags=["wxproducts"],
    responses={
        401: {"model": AuthoringError},
        403: {"model": AuthoringError},
        422: {"model": AuthoringError},
    },
)
async def preview_product(
    *,
    author: AuthorDep,
    response: Response,
    payload: ProductPreviewBody,
    cap_session: AdvisorySessionDep,
    weather_session: WxProductsSessionDep,
) -> ProductPreview:
    body = payload.root
    author.require_kind(body.kind)
    body.guidance = await guidance.validate(body.guidance)
    response.headers.update(NO_STORE)
    snapshot = (
        await advisories.snapshot(cap_session, weather_session)
        if body.kind in validation.ADVISORY_KINDS
        else None
    )
    return validation.preview(
        body,
        forecaster=author.user.full_name or author.user.email,
        advisories=snapshot,
    )


@router.post(
    "/wxproducts/products/preview/pdf",
    response_class=Response,
    status_code=200,
    summary="Render a draft product PDF preview",
    description="Renders unsaved forecast (including the Marine Forecast), bulletin, outlook or Climate Bulletin content with the issued PDF layout, watermarked as a draft preview. Nothing is saved or published. A sheet designed for a fixed page count (the two-page Climate Bulletin) that runs longer is still rendered; `X-Sheet-Warning` says so in plain words.",
    tags=["wxproducts"],
    responses={
        200: {
            "headers": {
                "X-Sheet-Pages": {
                    "description": "Number of pages the sheet rendered to.",
                    "schema": {"type": "integer"},
                },
                "X-Sheet-Warning": {
                    "description": "Present only when the sheet runs past its designed page count; plain-language advice to shorten the longest text.",
                    "schema": {"type": "string"},
                },
            },
            "content": {
                "application/pdf": {"schema": {"type": "string", "format": "binary"}}
            },
        },
        401: {"model": AuthoringError},
        403: {"model": AuthoringError},
        422: {"model": AuthoringError},
    },
)
async def preview_product_pdf(
    *,
    author: AuthorDep,
    payload: ProductPreviewBody,
    cap_session: AdvisorySessionDep,
    weather_session: WxProductsSessionDep,
) -> Response:
    body = payload.root
    author.require_kind(body.kind)
    body.guidance = await guidance.validate(body.guidance)
    if body.kind not in forecast_pdf.SHEET_KINDS:
        raise ProductValidationError(["PDF preview is not available for this product"])
    snapshot = (
        await advisories.snapshot(cap_session, weather_session)
        if body.kind in validation.ADVISORY_KINDS
        else None
    )
    values = validation.normalize(
        body.kind,
        guidance.compose(body.kind, values_as_dict(body.values), body.guidance),
        forecaster=author.user.full_name or author.user.email,
        advisories=snapshot,
    )
    sheet = await run_in_threadpool(
        forecast_pdf.render_sheet,
        body.kind,
        values,
        status="DRAFT PREVIEW — NOT FOR ISSUE",
        revision="Unsaved draft preview",
        guidance=body.guidance,
        graphic_images=await guidance.images(body.guidance),
    )
    response = pdf_response(
        sheet.content, product_pdf_filename(body.kind, values, recorded_at=None)
    )
    response.headers["X-Sheet-Pages"] = str(sheet.pages)
    if warning := forecast_pdf.sheet_warning(body.kind, sheet.pages):
        response.headers["X-Sheet-Warning"] = warning
    return response


@router.get(
    "/wxproducts/products/{product_id}/revisions/{revision}/pdf",
    response_class=Response,
    status_code=200,
    summary="Download a saved weather revision PDF",
    description="Staff-only saved revision export; drafts and historical publications are explicitly labelled. Does not publish or change records. Every authored kind has a sheet, including the Marine Forecast and Climate Bulletin; a kind with no layout returns 422. The download file name is human and dated, for example 'GMS Morning Forecast 2026-10-23 0700 (rev 3).pdf'.",
    tags=["wxproducts"],
    responses={
        200: {
            "headers": {
                "Content-Disposition": {
                    "description": "Attachment with a human, dated file name (ASCII filename plus RFC 6266 filename*).",
                    "schema": {"type": "string"},
                }
            },
            "content": {
                "application/pdf": {"schema": {"type": "string", "format": "binary"}}
            },
        },
        401: {"model": AuthoringError},
        403: {"model": AuthoringError},
        404: {"model": AuthoringError},
        503: {"model": AuthoringError},
    },
)
async def product_revision_pdf(
    *, author: AuthorDep, session: AuthoringSessionDep, product_id: UUID, revision: int
) -> Response:
    try:
        source = await service.pdf_source(
            session, product_id, revision, author.allowed_kinds
        )
        content = await run_in_threadpool(
            pdf.render_product_pdf,
            source,
            graphic_images=await guidance.images(source.guidance),
        )
    except SQLAlchemyError, OSError, TimeoutError:
        raise WeatherUnavailable()
    return pdf_response(
        content,
        product_pdf_filename(
            source.kind,
            values_as_dict(source.values),
            recorded_at=source.recorded_at,
            revision=revision,
        ),
        "attachment",
    )


STAFF_ERRORS: dict[int | str, dict[str, Any]] = {
    401: {"model": AuthoringError, "description": "Sign-in required"},
    403: {"model": AuthoringError, "description": "Outlook product access denied"},
    503: {"model": AuthoringError, "description": "Weather database unavailable"},
}


def system_view(system: TropicalSystem) -> TropicalSystemRead:
    return TropicalSystemRead.model_validate(system)


def public_identity(
    system: TropicalSystem, entry: TropicalSystemEntry
) -> dict[str, object]:
    """Public identity comes from the published issue, not the live row.

    Name, type and NHC storm id are as saved with that issue; only the status is
    live (a closed system stays listed until the outlook stops listing it).
    """
    return {
        **system_view(system).model_dump(),
        "name": entry.name,
        "feature_type": entry.feature_type,
        "nhc_storm_id": entry.nhc_storm_id,
    }


@router.get(
    "/wxproducts/tropical-systems",
    response_model=TropicalSystemList,
    status_code=200,
    summary="List tracked tropical systems",
    description="Tracked systems newest first, optionally filtered by status and season. Needs product access to the outlook.",
    tags=["wxproducts"],
    responses=STAFF_ERRORS,
)
async def list_tropical_systems(
    *,
    author: AuthorDep,
    session: AuthoringSessionDep,
    response: Response,
    status_filter: Annotated[TropicalSystemStatus | None, Query(alias="status")] = None,
    season: Annotated[int | None, Query(ge=2000, le=2100)] = None,
    limit: Annotated[int, Query(ge=1, le=200)] = 100,
    offset: Annotated[int, Query(ge=0, le=10000)] = 0,
) -> TropicalSystemList:
    response.headers.update(NO_STORE)
    author.require_kind(tropical_systems.TRACKED_KIND)
    try:
        rows = await tropical_systems.list_systems(
            session, status=status_filter, season=season, limit=limit, offset=offset
        )
    except SQLAlchemyError, OSError, TimeoutError:
        raise WeatherUnavailable()
    return TropicalSystemList(systems=[system_view(row) for row in rows])


@router.post(
    "/wxproducts/tropical-systems",
    response_model=TropicalSystemRead,
    status_code=status.HTTP_201_CREATED,
    summary="Start tracking a tropical system",
    description="Creates a tracked system by hand and assigns its season label, for example 'GMS 2026-07'.",
    tags=["wxproducts"],
    responses={
        **STAFF_ERRORS,
        409: {"model": AuthoringError, "description": "NHC storm identifier in use"},
        422: {"model": AuthoringError, "description": "Invalid system"},
    },
)
async def create_tropical_system(
    *,
    author: AuthorDep,
    session: AuthoringSessionDep,
    response: Response,
    body: TropicalSystemCreate,
) -> TropicalSystemRead:
    response.headers.update(NO_STORE)
    author.require_kind(tropical_systems.TRACKED_KIND)
    try:
        system = await tropical_systems.create_system(session, body, author.user)
    except SQLAlchemyError, OSError, TimeoutError:
        raise WeatherUnavailable()
    return system_view(system)


@router.patch(
    "/wxproducts/tropical-systems/{system_id}",
    response_model=TropicalSystemRead,
    status_code=200,
    summary="Update a tracked tropical system",
    description="Rename it, link NHC identifiers, close it (dissipated, merged, out of area or duplicate) or reopen it. A merged system names the system it continues as.",
    tags=["wxproducts"],
    responses={
        **STAFF_ERRORS,
        404: {"model": AuthoringError, "description": "Tracked system not found"},
        409: {"model": AuthoringError, "description": "NHC storm identifier in use"},
        422: {"model": AuthoringError, "description": "Invalid change"},
    },
)
async def update_tropical_system(
    *,
    author: AuthorDep,
    session: AuthoringSessionDep,
    response: Response,
    system_id: UUID,
    body: TropicalSystemUpdate,
) -> TropicalSystemRead:
    response.headers.update(NO_STORE)
    author.require_kind(tropical_systems.TRACKED_KIND)
    try:
        system = await tropical_systems.update_system(
            session, system_id, body, author.user
        )
    except SQLAlchemyError, OSError, TimeoutError:
        raise WeatherUnavailable()
    return system_view(system)


@router.get(
    "/wxproducts/tropical-systems/{system_id}/history",
    response_model=TropicalSystemHistory,
    status_code=200,
    summary="Load a tracked system's history",
    description="Every outlook entry for the system, oldest first, drafts included.",
    tags=["wxproducts"],
    responses={
        **STAFF_ERRORS,
        404: {"model": AuthoringError, "description": "Tracked system not found"},
    },
)
async def load_tropical_system_history(
    *,
    author: AuthorDep,
    session: AuthoringSessionDep,
    response: Response,
    system_id: UUID,
) -> TropicalSystemHistory:
    response.headers.update(NO_STORE)
    author.require_kind(tropical_systems.TRACKED_KIND)
    try:
        system = await tropical_systems.get_system(session, system_id)
        entries = await tropical_systems.history(
            session, system_id, published_only=False
        )
    except SQLAlchemyError, OSError, TimeoutError:
        raise WeatherUnavailable()
    return TropicalSystemHistory(
        system=system_view(system),
        entries=[TropicalSystemEntryRead.model_validate(entry) for entry in entries],
    )


@router.get(
    "/wxproducts/public/tropical-systems",
    response_model=TropicalSystemPublicList,
    status_code=200,
    summary="List active tropical systems",
    description="Anonymous list of active tracked systems that appear in a published outlook, each with its latest published entry. Drafts are never shown.",
    tags=["wxproducts"],
    responses={503: {"model": AuthoringError}},
)
async def list_public_tropical_systems(
    *, session: AuthoringSessionDep, response: Response
) -> TropicalSystemPublicList:
    response.headers.update(NO_STORE)
    try:
        # The public tracker agrees with the published product: it lists the
        # systems in the most recent current outlook and nothing else.
        current = await service.latest_current_outlook(session)
        rows = (
            await tropical_systems.public_active(session, current.id, current.revision)
            if current
            else []
        )
    except SQLAlchemyError, OSError, TimeoutError:
        raise WeatherUnavailable()
    return TropicalSystemPublicList(
        systems=[
            TropicalSystemPublic.model_validate(
                {
                    **public_identity(system, entry),
                    "latest": TropicalSystemPublicEntry.model_validate(entry),
                }
            )
            for system, entry in rows
        ]
    )


@router.get(
    "/wxproducts/public/tropical-systems/{system_id}",
    response_model=TropicalSystemPublicHistory,
    status_code=200,
    summary="Get one tropical system's published history",
    description="Anonymous history of positions and formation chances from published outlooks only, oldest first. A system that was never published is 404.",
    tags=["wxproducts"],
    responses={404: {"model": AuthoringError}, 503: {"model": AuthoringError}},
)
async def get_public_tropical_system(
    *, session: AuthoringSessionDep, response: Response, system_id: UUID
) -> TropicalSystemPublicHistory:
    response.headers.update(NO_STORE)
    try:
        system = await tropical_systems.get_system(session, system_id)
        entries = await tropical_systems.history(
            session, system_id, published_only=True
        )
    except SQLAlchemyError, OSError, TimeoutError:
        raise WeatherUnavailable()
    if not entries:
        raise NotFoundError("Tracked system not found")
    return TropicalSystemPublicHistory.model_validate(
        {
            **public_identity(system, entries[-1]),
            "entries": [
                TropicalSystemPublicEntry.model_validate(entry) for entry in entries
            ],
        }
    )


async def _finished(export_id: UUID, user_id: UUID, rows: int) -> None:
    await audit_exports.record_done(
        scope="wxproducts", export_id=export_id, actor_id=user_id, rows=rows
    )


@router.get(
    "/wxproducts/export",
    response_model=None,
    status_code=200,
    summary="Export published weather products",
    description=(
        "Streams every published product revision whose publication time is in "
        "`start` (inclusive) to `end` (exclusive), at most 366 days, as CSV or JSON "
        "with the same columns: product, kind, issue time, revision, action, "
        "publication time, forecaster name and fields. Read-only; needs "
        "`wxproducts.products.export`. Each export writes an audit entry when it starts."
    ),
    tags=["wxproducts"],
    responses={
        **STAFF_ERRORS,
        403: {"model": AuthoringError, "description": "Export permission denied"},
        429: {"model": RateLimitedBody, "description": "Too many exports"},
        413: {"model": AuthoringError, "description": "Too many rows for one export"},
        422: {"model": AuthoringError, "description": "Invalid range"},
        200: {
            "description": "The revisions",
            "content": {
                "text/csv": {"schema": {"type": "string"}},
                "application/json": {"schema": {"type": "array", "items": {}}},
            },
        },
    },
)
@limiter.limit("5/minute", key_func=account_address)
async def export_products(
    request: Request,
    *,
    author: AuthorDep,
    app_session: SessionDep,
    session: AuthoringSessionDep,
    start: Annotated[datetime, Query(description="Inclusive start (with time zone)")],
    end: Annotated[datetime, Query(description="Exclusive end (with time zone)")],
    export_format: Annotated[
        export_stream.ExportFormat, Query(alias="format")
    ] = export_stream.ExportFormat.CSV,
) -> StreamingResponse:
    _ = request
    require_permission(
        current_user=author.user, permission_key="wxproducts.products.export"
    )
    export_stream.check_range(start, end)
    try:
        rows = await export.count(session, start, end, author.allowed_kinds)
    except SQLAlchemyError, OSError, TimeoutError:
        raise WeatherUnavailable()
    if rows > export_stream.MAX_ROWS:
        raise AppException("Too many rows for one export; choose a shorter range", 413)
    export_id = uuid4()
    user_id = author.user.id
    await audit_exports.record_start(
        app_session,
        scope="wxproducts",
        export_id=export_id,
        actor_id=user_id,
        values={
            "format": export_format.value,
            "start": start.isoformat(),
            "end": end.isoformat(),
            "kinds": ",".join(sorted(author.allowed_kinds)),
            "rows": rows,
        },
    )
    await app_session.commit()
    await release_before_streaming(app_session, session)
    return StreamingResponse(
        export.stream(
            start,
            end,
            author.allowed_kinds,
            export_format,
            on_complete=partial(_finished, export_id, user_id),
        ),
        media_type=export_stream.MEDIA_TYPES[export_format],
        headers={
            **NO_STORE,
            "X-Content-Type-Options": "nosniff",
            "Content-Disposition": f'attachment; filename="gms-products.{export_format.value}"',
        },
    )
