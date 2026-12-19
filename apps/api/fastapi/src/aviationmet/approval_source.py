"""aviationmet's part of the approvals inbox (#4445): drafts waiting for a check.

Installed by ``register()`` from the manifest's ``registrations``, so ``approvals``
imports no product code (``src/approvals/sources.py``). A kind is listed only when
the caller holds its check key in the organisation; the caller's own drafts are
left out whether or not the organisation requires a second person, because the
inbox is for work that waits for someone else.
"""

from typing import TYPE_CHECKING

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.approvals import sources
from src.approvals.sources import ApprovalKind, PendingApproval
from src.utils.datetime import utc_now

from .models import (
    AviationWarning,
    Taf,
    TafMessageType,
    TafStatus,
    WarningKind,
    WarningStatus,
)

if TYPE_CHECKING:
    from src.organisations.dependencies import OrgContext

TAF_CHECK = "aviationmet.tafs.check"
WARNING_CHECK = "aviationmet.warnings.check"
#: The desk pages of the GMS portal (``apps/web/gaa-admin``).
TAF_PATH = "/wxproducts/taf"
WARNING_PATH = "/wxproducts/warnings"

_WARNING_KINDS = {
    WarningKind.AERODROME.value: (ApprovalKind.AERODROME_WARNING, "Aerodrome warning"),
    WarningKind.WIND_SHEAR.value: (
        ApprovalKind.WIND_SHEAR_WARNING,
        "Wind shear warning",
    ),
}


async def pending(
    session: AsyncSession, caller: OrgContext, limit: int
) -> list[PendingApproval]:
    # Imported here: registration runs while src.database loads.
    from src.organisations import grants

    # Naive UTC, like the columns.
    now = utc_now().replace(tzinfo=None)
    found: list[PendingApproval] = []
    if await grants.has_org_permission(
        session, membership=caller.membership, permission_key=TAF_CHECK
    ):
        tafs = await session.scalars(
            select(Taf)
            .where(
                Taf.organisation_id == caller.organisation_id,
                Taf.status == TafStatus.DRAFT.value,
                Taf.message_type != TafMessageType.CANCELLATION.value,
                Taf.drafted_by != caller.user.id,
                Taf.valid_to > now,
            )
            .order_by(Taf.updated_at.desc(), Taf.id.desc())
            .limit(limit)
        )
        found.extend(
            PendingApproval(
                kind=ApprovalKind.TAF,
                id=taf.id,
                title=f"{taf.message_type} {taf.aerodrome}, valid "
                f"{taf.valid_from:%d %H%M}Z to {taf.valid_to:%d %H%M}Z",
                author_id=taf.drafted_by,
                submitted_at=taf.updated_at,
                link_path=TAF_PATH,
            )
            for taf in tafs
        )
    if await grants.has_org_permission(
        session, membership=caller.membership, permission_key=WARNING_CHECK
    ):
        warnings = await session.scalars(
            select(AviationWarning)
            .where(
                AviationWarning.organisation_id == caller.organisation_id,
                AviationWarning.status == WarningStatus.DRAFT.value,
                AviationWarning.drafted_by != caller.user.id,
                AviationWarning.valid_to > now,
            )
            .order_by(AviationWarning.updated_at.desc(), AviationWarning.id.desc())
            .limit(limit)
        )
        for warning in warnings:
            kind, label = _WARNING_KINDS[warning.kind]
            found.append(
                PendingApproval(
                    kind=kind,
                    id=warning.id,
                    title=f"{label} {warning.aerodrome}: "
                    f"{warning.phenomenon.replace('_', ' ')}",
                    author_id=warning.drafted_by,
                    submitted_at=warning.updated_at,
                    link_path=WARNING_PATH,
                )
            )
    return found


def register() -> None:
    sources.register_source(pending)
