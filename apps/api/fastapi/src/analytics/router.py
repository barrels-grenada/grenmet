"""Organisation analytics routes (ADR-0075 slice 1, ADR-0025 zone ``org``).

Acts for the organisation named in ``X-Barrels-Organisation``. The read routes
need the ``analytics`` entitlement and the ``analytics.dashboard.view`` key; the
switch needs an owner (ADR-0075 decision 4: the owner role turns the dashboard
on; Barrels staff do it for GAA through the organisation's app access). Counts
only, never a visitor's trail; no superuser bypass. Routers commit.
"""

import csv
import io
from datetime import date
from typing import Annotated

from fastapi import APIRouter, Depends, Query, Response

from src.dependencies import SessionDep
from src.exceptions import AppException
from src.openapi_responses import AUTHENTICATED, BAD_REQUEST, NOT_FOUND
from src.organisations import service as organisation_service
from src.organisations.dependencies import OrgContext, OrgOwner, require_org_permission

from . import service
from .schemas import (
    AnalyticsDashboard,
    AnalyticsDashboardSwitch,
    AnalyticsDashboardSwitchPublic,
    AnalyticsDayCount,
    AnalyticsEventTotal,
)

router = APIRouter(prefix="/analytics", tags=["analytics"])

APP_KEY = "analytics"
VIEW_KEY = "analytics.dashboard.view"
Viewer = Annotated[OrgContext, Depends(require_org_permission(VIEW_KEY))]

READ_ERRORS = {**AUTHENTICATED, **BAD_REQUEST, **NOT_FOUND}


def _check_range(start: date, end: date) -> None:
    if end < start:
        raise AppException("The end day is before the start day", 400)
    if (end - start).days >= service.MAX_RANGE_DAYS:
        raise AppException(
            f"Ask for at most {service.MAX_RANGE_DAYS} days at a time", 400
        )


@router.get(
    "/org/dashboard",
    response_model=AnalyticsDashboard,
    summary="My organisation's daily totals",
    description=(
        "Counts for the organisation in the header between two days (inclusive, "
        "at most 366 days). Counts under 5 are merged into `other`, and `other` is "
        "withheld when it is under 5 too. Totals only: never one visitor's trail."
    ),
    operation_id="analyticsOrgDashboard",
    responses=READ_ERRORS,
)
async def org_dashboard(
    *,
    session: SessionDep,
    org: Viewer,
    start: Annotated[date, Query(description="First day, inclusive")],
    end: Annotated[date, Query(description="Last day, inclusive")],
) -> AnalyticsDashboard:
    _check_range(start, end)
    totals = await service.dashboard(
        session, organisation_id=org.organisation_id, start=start, end=end
    )
    return AnalyticsDashboard(
        start=start,
        end=end,
        small_count_threshold=service.SMALL_COUNT,
        events=[
            AnalyticsEventTotal(
                app=item.app,
                event=item.event,
                dimension_name=item.dimension_name,
                dimension_value=item.dimension_value,
                total=item.total,
                days=[AnalyticsDayCount(day=d, count=c) for d, c in item.days],
                other=item.other,
            )
            for item in totals
        ],
    )


@router.get(
    "/org/export",
    response_class=Response,
    summary="Export my organisation's daily totals as CSV",
    description=(
        "The same counts as the dashboard, one row per day, app, event and "
        "dimension, with the same small-count rule (counts under 5 appear only in "
        "the merged `other` row, and only when that is 5 or more)."
    ),
    operation_id="analyticsOrgExport",
    responses={
        **READ_ERRORS,
        200: {"content": {"text/csv": {"schema": {"type": "string"}}}},
    },
)
async def export_analytics_csv(
    *,
    session: SessionDep,
    org: Viewer,
    start: Annotated[date, Query(description="First day, inclusive")],
    end: Annotated[date, Query(description="Last day, inclusive")],
) -> Response:
    _check_range(start, end)
    totals = await service.dashboard(
        session, organisation_id=org.organisation_id, start=start, end=end
    )
    buffer = io.StringIO()
    writer = csv.writer(buffer)
    writer.writerow(["day", "app", "event", "dimension", "value", "count"])
    for item in totals:
        for day, count in item.days:
            writer.writerow(
                [
                    day.isoformat(),
                    item.app,
                    item.event,
                    item.dimension_name,
                    item.dimension_value,
                    count,
                ]
            )
        if item.other is not None:
            writer.writerow(
                [
                    "other",
                    item.app,
                    item.event,
                    item.dimension_name,
                    item.dimension_value,
                    item.other,
                ]
            )
    return Response(
        content=buffer.getvalue(),
        media_type="text/csv; charset=utf-8",
        headers={
            "Content-Disposition": f'attachment; filename="analytics-{start}-{end}.csv"'
        },
    )


@router.put(
    "/org/dashboard-switch",
    response_model=AnalyticsDashboardSwitchPublic,
    summary="Switch my organisation's dashboard on or off",
    description=(
        "Owners only (ADR-0075 decision 4). Switching on grants the organisation "
        "the `analytics` entitlement; switching off removes it. Counts already "
        "stored are kept."
    ),
    operation_id="analyticsOrgSetDashboardSwitch",
    responses={**AUTHENTICATED, **BAD_REQUEST, **NOT_FOUND},
)
async def set_dashboard_switch(
    *, session: SessionDep, org: OrgOwner, body: AnalyticsDashboardSwitch
) -> AnalyticsDashboardSwitchPublic:
    row = await organisation_service.set_app_enabled(
        session,
        organisation_id=org.organisation_id,
        app_key=APP_KEY,
        enabled=body.enabled,
    )
    enabled = row.enabled
    await session.commit()
    return AnalyticsDashboardSwitchPublic(enabled=enabled)
