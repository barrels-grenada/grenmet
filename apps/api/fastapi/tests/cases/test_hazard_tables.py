"""Hazard register tables: the database itself refuses what the rules forbid.

Every child points at its parent with a composite key on the organisation and the
programme, and states carry checks, so a bad row cannot be written even by a bug.
"""

import uuid
from datetime import date

import pytest
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from src.cases.hazard_models import (
    Hazard,
    HazardAssessment,
    HazardCaseLink,
    HazardClass,
    HazardControl,
    PublicReport,
    ReportPlace,
)
from src.cases.models import Case
from src.organisations.models import MembershipRole
from src.utils.datetime import utc_now
from tests.factories import make_user
from tests.organisations.support import make_org

pytestmark = pytest.mark.asyncio

SAFETY = "safety"
SECURITY = "aviation_security"


async def _org(db: AsyncSession) -> str:
    user = await make_user(db)
    org = await make_org(
        db,
        f"Airport {uuid.uuid4().hex[:6]}",
        members=((user, MembershipRole.OWNER),),
        apps=("safety",),
    )
    return org.id


async def _saved(
    db: AsyncSession, row: Hazard | HazardClass | Case | ReportPlace
) -> str:
    """Write a parent row for good, so a refused child does not roll it back."""
    db.add(row)
    await db.flush()
    row_id = row.id
    await db.commit()
    return row_id


def _hazard(org: str, programme: str = SAFETY, **fields: object) -> Hazard:
    values: dict[str, object] = {
        "organisation_id": org,
        "programme": programme,
        "reference": f"HAZ-2026-{uuid.uuid4().hex[:4]}",
        "title": "Birds near the runway",
        "owner_user_id": uuid.uuid4(),
        "review_date": date(2027, 6, 1),
        "created_by": uuid.uuid4(),
    }
    values.update(fields)
    return Hazard(**values)


async def _refused(db: AsyncSession, *rows: object) -> None:
    db.add_all(rows)
    with pytest.raises(IntegrityError):
        await db.flush()
    await db.rollback()


def _control(hazard_id: str, org: str, **fields: object) -> HazardControl:
    values: dict[str, object] = {
        "hazard_id": hazard_id,
        "organisation_id": org,
        "programme": SAFETY,
        "description": "Bird patrol",
        "owner_user_id": uuid.uuid4(),
        "next_check_date": date(2027, 3, 1),
        "created_by": uuid.uuid4(),
    }
    values.update(fields)
    return HazardControl(**values)


async def test_a_hazard_cannot_use_a_class_of_another_programme(
    db_async: AsyncSession,
) -> None:
    org = await _org(db_async)
    other = await _saved(
        db_async, HazardClass(organisation_id=org, programme=SECURITY, name="Intrusion")
    )
    await _refused(db_async, _hazard(org, class_id=other))


async def test_a_hazard_cannot_use_a_class_of_another_organisation(
    db_async: AsyncSession,
) -> None:
    org, elsewhere = await _org(db_async), await _org(db_async)
    foreign = await _saved(
        db_async,
        HazardClass(organisation_id=elsewhere, programme=SAFETY, name="Wildlife"),
    )
    await _refused(db_async, _hazard(org, class_id=foreign))


async def test_class_names_are_unique_per_programme_ignoring_case(
    db_async: AsyncSession,
) -> None:
    org = await _org(db_async)
    await _saved(
        db_async, HazardClass(organisation_id=org, programme=SAFETY, name="Natural")
    )
    await _refused(
        db_async, HazardClass(organisation_id=org, programme=SAFETY, name="natural")
    )


async def test_an_assessment_cannot_join_a_hazard_of_another_programme(
    db_async: AsyncSession,
) -> None:
    org = await _org(db_async)
    hazard_id = await _saved(db_async, _hazard(org))
    await _refused(
        db_async,
        HazardAssessment(
            hazard_id=hazard_id,
            organisation_id=org,
            programme=SECURITY,
            kind="initial",
            likelihood=3,
            likelihood_label="Remote",
            severity="C",
            severity_label="Major",
            band="tolerable",
            assessed_by=uuid.uuid4(),
        ),
    )


async def test_a_control_cannot_join_a_hazard_of_another_organisation(
    db_async: AsyncSession,
) -> None:
    org, elsewhere = await _org(db_async), await _org(db_async)
    hazard_id = await _saved(db_async, _hazard(org))
    await _refused(db_async, _control(hazard_id, elsewhere))


async def test_retiring_a_hazard_needs_a_reason(db_async: AsyncSession) -> None:
    org = await _org(db_async)
    await _refused(db_async, _hazard(org, status="retired"))


async def test_an_ended_control_needs_a_reason(db_async: AsyncSession) -> None:
    org = await _org(db_async)
    hazard_id = await _saved(db_async, _hazard(org))
    await _refused(db_async, _control(hazard_id, org, status="ended"))


async def test_a_link_joins_a_hazard_and_a_case_of_the_same_programme_only(
    db_async: AsyncSession,
) -> None:
    org = await _org(db_async)
    hazard_id = await _saved(db_async, _hazard(org))
    case_id = await _saved(
        db_async,
        Case(
            organisation_id=org,
            programme=SECURITY,
            reference="SEC-2026-0001",
            title="Gate left open",
            reported_by=uuid.uuid4(),
        ),
    )
    await _refused(
        db_async,
        HazardCaseLink(
            hazard_id=hazard_id,
            case_id=case_id,
            organisation_id=org,
            programme=SAFETY,
            created_by=uuid.uuid4(),
        ),
    )


async def test_a_place_code_must_be_long_and_unique(db_async: AsyncSession) -> None:
    org = await _org(db_async)
    await _refused(
        db_async,
        ReportPlace(
            organisation_id=org,
            programme=SAFETY,
            name="Gate 1",
            code="short",
            created_by=uuid.uuid4(),
        ),
    )
    first = ReportPlace(
        organisation_id=org, programme=SAFETY, name="Gate 1", created_by=uuid.uuid4()
    )
    db_async.add(first)
    await db_async.flush()
    code = first.code
    assert len(code) >= 22
    await db_async.commit()
    await _refused(
        db_async,
        ReportPlace(
            organisation_id=org,
            programme=SAFETY,
            name="Gate 2",
            code=code,
            created_by=uuid.uuid4(),
        ),
    )


async def test_a_report_keeps_name_and_contact_together_and_sorting_consistent(
    db_async: AsyncSession,
) -> None:
    org = await _org(db_async)
    place_id = await _saved(
        db_async,
        ReportPlace(
            organisation_id=org,
            programme=SAFETY,
            name="Gate 1",
            created_by=uuid.uuid4(),
        ),
    )

    def report(**fields: object) -> PublicReport:
        values: dict[str, object] = {
            "organisation_id": org,
            "programme": SAFETY,
            "place_id": place_id,
            "words": "A loose panel by the door",
        }
        values.update(fields)
        return PublicReport(**values)

    sorted_fields = {"sorted_by": uuid.uuid4(), "sorted_at": utc_now()}
    # A name with no contact; closed with no reason; a case with no case id; a
    # sorted report with no sorter.
    await _refused(db_async, report(reporter_name="Pat"))
    await _refused(db_async, report(status="closed", **sorted_fields))
    await _refused(db_async, report(status="made_case", **sorted_fields))
    await _refused(db_async, report(status="closed", close_reason="Duplicate"))
    db_async.add(report())
    await db_async.flush()
