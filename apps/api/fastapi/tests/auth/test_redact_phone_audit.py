"""A deleted account's phone history in the HR audit log is redacted (#3532)."""

import uuid
from datetime import date

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit.models import AuditEntry
from src.auth import service, usernames
from src.hr.models import EmploymentStatus
from tests.factories import make_department, make_employee, make_user

MARK = usernames.REDACTED


async def _add(
    db: AsyncSession,
    user_id: uuid.UUID,
    record_type: str,
    changes: list[dict[str, object]],
) -> uuid.UUID:
    entry = AuditEntry(
        entity_type="employee",
        entity_id=str(user_id),
        record_type=record_type,
        record_id=str(user_id),
        action="updated",
        actor_user_id=user_id,
        changes=changes,
    )
    db.add(entry)
    await db.commit()
    return entry.id


def _change(field: str, old: object, new: object) -> dict[str, object]:
    return {"field": field, "old": old, "new": new, "sensitive": True}


async def _changes(db: AsyncSession, entry_id: uuid.UUID) -> list[dict[str, object]]:
    db.expire_all()
    row = await db.scalar(select(AuditEntry).where(AuditEntry.id == entry_id))
    assert row is not None
    return list(row.changes)


async def test_deletion_redacts_phone_numbers_and_the_cleared_profile_history(
    db_async: AsyncSession,
) -> None:
    user = await make_user(db_async)
    user_id = user.id
    account = await _add(
        db_async,
        user_id,
        "account_contact",
        [_change("contact_phone", "+14735550101", "+14735550102")],
    )
    profile = await _add(
        db_async,
        user_id,
        "user_profile",
        [
            _change("phone", "+14735550103", "+14735550104"),
            _change("date_of_birth", "1990-01-01", "1990-01-02"),
        ],
    )
    other = await make_user(db_async)
    others = await _add(
        db_async,
        other.id,
        "account_contact",
        [_change("contact_phone", "+14735550199", "+14735550198")],
    )

    await service.delete_user(session=db_async, user=user)

    (contact,) = await _changes(db_async, account)
    assert (contact["field"], contact["old"], contact["new"]) == (
        "contact_phone",
        MARK,
        MARK,
    )
    phone, born = await _changes(db_async, profile)
    assert (phone["old"], phone["new"]) == (MARK, MARK)
    # A customer's date of birth is removed by the deletion, so its history goes too.
    assert (born["old"], born["new"]) == (MARK, MARK)
    # The other person's row is untouched.
    assert (await _changes(db_async, others))[0]["old"] == "+14735550199"
    # The rows themselves stay, with their actor.
    rows = (
        await db_async.scalars(
            select(AuditEntry).where(AuditEntry.entity_id == str(user_id))
        )
    ).all()
    assert {r.record_type for r in rows} >= {"account_contact", "user_profile"}
    leaked = [
        c
        for r in rows
        for c in r.changes
        if str(c.get("old")).startswith("+1473")
        or str(c.get("new")).startswith("+1473")
    ]
    assert leaked == []


async def test_redacting_twice_changes_nothing_more(db_async: AsyncSession) -> None:
    user = await make_user(db_async)
    await _add(
        db_async,
        user.id,
        "account_contact",
        [_change("contact_phone", "+14735550101", None)],
    )
    assert await service.redact_phone_audit(db_async, user_id=user.id) == 1
    assert await service.redact_phone_audit(db_async, user_id=user.id) == 0


async def test_every_cleared_field_loses_its_history_and_the_rest_stays(
    db_async: AsyncSession,
) -> None:
    user = await make_user(db_async)
    entry = await _add(
        db_async,
        user.id,
        "user_profile",
        [
            _change("emergency_contact_name", "Kin", "Next"),
            _change("emergency_contact_phone", "+14735550111", "+14735550112"),
            _change("emergency_contact_relationship", "Sister", "Aunt"),
            _change("gender", "female", None),
            _change("nationality", "Grenadian", None),
            _change("date_of_birth", "1990-01-01", None),
            _change("job_note", "keep", "keep"),
        ],
    )
    address = await _add(
        db_async,
        user.id,
        "user_address",
        [_change("line_1", "1 Church St", "2 Church St"), _change("city", "A", "B")],
    )

    await service.delete_user(session=db_async, user=user)

    changes = {c["field"]: c for c in await _changes(db_async, entry)}
    for field in (
        "emergency_contact_name",
        "emergency_contact_phone",
        "emergency_contact_relationship",
        "gender",
        "nationality",
        "date_of_birth",
    ):
        assert (changes[field]["old"], changes[field]["new"]) == (MARK, MARK), field
    assert (changes["job_note"]["old"], changes["job_note"]["new"]) == ("keep", "keep")
    assert all(
        (c["old"], c["new"]) == (MARK, MARK) for c in await _changes(db_async, address)
    )


async def test_a_former_employees_birth_date_and_address_history_is_kept(
    db_async: AsyncSession,
) -> None:
    user = await make_user(db_async)
    department = await make_department(db_async)
    record = await make_employee(db_async, user=user, department_id=department.id)
    record.status = EmploymentStatus.TERMINATED
    record.end_date = date(2020, 6, 30)
    await db_async.commit()
    entry = await _add(
        db_async,
        user.id,
        "user_profile",
        [
            _change("phone", "+14735550113", None),
            _change("date_of_birth", "1990-01-01", "1990-01-02"),
        ],
    )
    address = await _add(
        db_async, user.id, "user_address", [_change("line_1", "1 Church St", None)]
    )

    await service.delete_user(session=db_async, user=user)

    phone, born = await _changes(db_async, entry)
    assert (phone["old"], phone["new"]) == (MARK, MARK)
    assert (born["old"], born["new"]) == ("1990-01-01", "1990-01-02")
    assert (await _changes(db_async, address))[0]["old"] == "1 Church St"
