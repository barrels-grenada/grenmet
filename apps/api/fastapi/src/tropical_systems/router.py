"""Routes of the tracked tropical systems (#3001, moved from wxproducts).

URLs, tag, schemas and permission keys are unchanged. The outlook access check
is ``dependencies.get_author``; the weather database session is the neutral one
in ``src/alert_sources.py`` (installed by wxproducts).
"""

import logging
from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, Query, Response, status
from sqlalchemy.exc import SQLAlchemyError

from src import outlook_hooks
from src.alert_sources import WeatherSessionDep, WeatherUnavailable
from src.auth.policy import require_permission
from src.exceptions import NotFoundError
from src.models import AuthoringError
from src.weather_models import TropicalSystem, TropicalSystemEntry

from . import service
from .dependencies import AuthorDep
from .schemas import (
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
)

router = APIRouter()
logger = logging.getLogger(__name__)
NO_STORE = {"Cache-Control": "no-store"}
SYSTEM_CREATE_KEY = "wxproducts.systems.create"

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
    _author: AuthorDep,
    session: WeatherSessionDep,
    response: Response,
    status_filter: Annotated[TropicalSystemStatus | None, Query(alias="status")] = None,
    season: Annotated[int | None, Query(ge=2000, le=2100)] = None,
    limit: Annotated[int, Query(ge=1, le=200)] = 100,
    offset: Annotated[int, Query(ge=0, le=10000)] = 0,
) -> TropicalSystemList:
    response.headers.update(NO_STORE)
    try:
        rows = await service.list_systems(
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
    description="Creates a tracked system by hand and assigns its season label, for example 'GMS 2026-07'. Needs outlook access and `wxproducts.systems.create`.",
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
    session: WeatherSessionDep,
    response: Response,
    body: TropicalSystemCreate,
) -> TropicalSystemRead:
    response.headers.update(NO_STORE)
    require_permission(current_user=author, permission_key=SYSTEM_CREATE_KEY)
    try:
        system = await service.create_system(session, body, author)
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
    session: WeatherSessionDep,
    response: Response,
    system_id: UUID,
    body: TropicalSystemUpdate,
) -> TropicalSystemRead:
    response.headers.update(NO_STORE)
    try:
        system = await service.update_system(session, system_id, body, author)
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
    _author: AuthorDep,
    session: WeatherSessionDep,
    response: Response,
    system_id: UUID,
) -> TropicalSystemHistory:
    response.headers.update(NO_STORE)
    try:
        system = await service.get_system(session, system_id)
        entries = await service.history(session, system_id, published_only=False)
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
    *, session: WeatherSessionDep, response: Response
) -> TropicalSystemPublicList:
    response.headers.update(NO_STORE)
    try:
        # The public tracker agrees with the published product: it lists the
        # systems in the most recent current outlook and nothing else.
        current = await outlook_hooks.current_outlook(session)
        rows = (
            await service.public_active(session, current.product_id, current.revision)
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
    *, session: WeatherSessionDep, response: Response, system_id: UUID
) -> TropicalSystemPublicHistory:
    response.headers.update(NO_STORE)
    try:
        system = await service.get_system(session, system_id)
        entries = await service.history(session, system_id, published_only=True)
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
