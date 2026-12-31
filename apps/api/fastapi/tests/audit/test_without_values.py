"""Fields tracked ``without_values`` keep the fact of a change, never the value."""

import uuid

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit import registry
from src.audit.listener import REDACTED
from src.audit.models import AuditEntry
from src.auth.usernames import REDACTED as USERNAME_REDACTED
from src.incidents.models import Incident, IncidentParty
from src.organisations.models import MembershipRole
from src.utils.datetime import utc_now
from tests.factories import make_user
from tests.organisations.support import make_org

pytestmark = pytest.mark.asyncio

SECRET = "Zebrafish ointment"
OTHER = "Quillfeather gel"


def test_the_word_is_the_one_the_trail_uses_today() -> None:
    assert REDACTED == USERNAME_REDACTED


async def _party(db: AsyncSession) -> IncidentParty:
    user = await make_user(db)
    org = await make_org(
        db, f"Airport {uuid.uuid4().hex[:6]}", members=((user, MembershipRole.OWNER),)
    )
    incident = Incident(
        organisation_id=org.id,
        reference=f"INC-2027-{uuid.uuid4().hex[:4]}",
        title="Fall",
        occurred_at=utc_now(),
        reported_by=user.id,
    )
    db.add(incident)
    await db.flush()
    party = IncidentParty(
        incident_id=incident.id,
        organisation_id=org.id,
        kind="involved",
        name="Ann Example",
        affiliation="other",
        treatment=SECRET,
        added_by=user.id,
    )
    db.add(party)
    await db.commit()
    return party


async def _changes(db: AsyncSession, party_id: str, action: str) -> list[dict]:
    rows = await db.scalars(
        select(AuditEntry)
        .where(
            AuditEntry.record_type == "incident_party",
            AuditEntry.record_id == party_id,
            AuditEntry.action == action,
        )
        .order_by(AuditEntry.created_at, AuditEntry.id)
    )
    return [c for row in rows for c in row.changes]


def _by_field(changes: list[dict], field: str) -> list[dict]:
    return [c for c in changes if c["field"] == field]


async def test_created_changed_cleared_and_deleted(db_async: AsyncSession) -> None:
    party = await _party(db_async)
    pid = party.id

    [created] = _by_field(await _changes(db_async, pid, "create"), "treatment")
    assert created["new"] == REDACTED
    assert created["old"] is None
    assert created["sensitive"] is True
    # A field with no value leaves nothing behind.
    assert _by_field(await _changes(db_async, pid, "create"), "treated_by") == []

    party.treatment = OTHER
    party.treated_by = "A nurse"
    await db_async.commit()
    update = await _changes(db_async, pid, "update")
    [text] = _by_field(update, "treatment")
    assert (text["old"], text["new"]) == (REDACTED, REDACTED)
    [by] = _by_field(update, "treated_by")
    assert (by["old"], by["new"]) == (None, REDACTED)

    party.treatment = None
    await db_async.commit()
    [cleared] = _by_field((await _changes(db_async, pid, "update")), "treatment")[-1:]
    assert (cleared["old"], cleared["new"]) == (REDACTED, None)

    await db_async.delete(party)
    await db_async.commit()
    deleted = await _changes(db_async, pid, "delete")
    [gone] = _by_field(deleted, "treated_by")
    assert (gone["old"], gone["new"]) == (REDACTED, None)

    stored = (
        await db_async.scalars(
            select(AuditEntry.changes).where(AuditEntry.record_id == pid)
        )
    ).all()
    for word in (SECRET, OTHER, "A nurse"):
        assert word not in str(stored)


async def test_other_fields_keep_their_values(db_async: AsyncSession) -> None:
    party = await _party(db_async)
    party.name = "Anne Example"
    await db_async.commit()
    [name] = _by_field(await _changes(db_async, party.id, "update"), "name")
    assert (name["old"], name["new"]) == ("Ann Example", "Anne Example")
    tracked = registry.tracked(IncidentParty)
    assert tracked is not None
    assert tracked.without_values == {"injury_notes", "treatment", "treated_by"}
