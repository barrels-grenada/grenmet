"""After a deletion, nothing of the person is left in the main database.

One person gets a random mark in every value the database can hold about them
(``tests/personal_data/people.py``, every value carries its own place); a second person gets the same kinds of rows with another
mark. The first is deleted with ``service.delete_user``. Then every table of the
database is searched for the mark, one generic query per table. What is found must be
declared below, each place with the rule that keeps it (``KEPT``), or with a
recommendation where no document decides (``UNDECIDED``). A place that a later change
handles may stand in ``FOR_LATER`` until that change. A declared place where the
mark is not found fails too, so the lists stay true. The second person's rows must all
still be there, unchanged.
"""

import re
from datetime import timedelta

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from src import outbox
from src.auth import service
from src.auth.models import User
from src.email_config import email_settings
from src.notifications import outbox_handlers
from src.notifications import service as notification_service
from src.orm import Base
from src.utils.datetime import utc_now
from tests.personal_data.map import PERSON
from tests.personal_data.people import Person, seed_person

#: "table.column": the document and section that keep it, and what is kept.
KEPT: dict[str, str] = {
    "org.contact.name": "security.md 'Account deletion' (business contact record, not scrubbed by design); ADR-0033 amendment 3; owner 29 Nov 2026",
    "org.contact.email": "same",
    "org.contact.phone": "same",
    "org.contact_consent.source": "same (consent history of the business's contact)",
    "bookings.booking.booked_name": "privacy/bookings.md 'Asking for deletion': the business keeps its booking record unless the contact is erased",
    "bookings.booking.notes": "same",
    "bookings.booking.cancel_reason": "same",
    "bookings.booking.deposit_received_reference": "same: the business's note of a payment",
    "bookings.booking_event.note": "same",
    "bookings.customer.staff_notes": "same; security.md 'Data retention' (staff notes)",
    "bookings.customer_note_version.staff_notes": "same",
    "events.suggestions.title": "events/account_deletion.py: suggestions keep the event details and lose the submitter",
    "events.suggestions.notes": "events/account_deletion.py: suggestions keep the event details and lose the submitter",
    "contact_message.name": "security.md 'Data retention': 24 months after the message, not linked to the account",
    "contact_message.email": "same",
    "contact_message.subject": "same",
    "contact_message.message": "same",
    "contact_data_request.name": "same",
    "contact_data_request.email": "same",
    "contact_data_request.organisation": "same",
    "contact_data_request.purpose": "same",
    "platform.idempotency_key.response": "idempotency.py: stored answers live 24 hours, then the daily purge deletes them",
    "superuser_invitation.email": "security.md 'Data retention': an ended invitation is deleted 90 days after it ended; open ones go at once",
    "superuser_invitation.reason": "same",
    "hr.user_profile.date_of_birth": "owner 14 Nov 2026 (ADR-0058 section 7): birth date kept for six years for a person with an employment record",
    "hr.leave_request.leave_address": "kept with the employment record like the home address; the six-year job clears it (tests/hr/test_account_deletion_contact_details.py)",
    "hr.user_address.line_1": "owner 14 Nov 2026 (ADR-0058 section 7): address kept for six years for a person with an employment record",
    "hr.user_address.line_2": "same",
    "hr.user_address.city": "same",
    "hr.user_address.postal_code": "same",
}

#: Audit rows that keep a value, by (entity_type, record_type), with the rule.
AUDIT_KEPT: dict[tuple[str, str], str] = {
    (
        "employee",
        "user_profile",
    ): "the date of birth, kept with the employment record and its history (#3532)",
    (
        "platform_organisation",
        "contact_consent",
    ): "same as org.contact_consent: the business keeps its consent history",
    (
        "employee",
        "user_address",
    ): "owner 14 Nov 2026: history of the kept address stays with it (hr/account_deletion.py)",
}

#: No document decides. One line: what is recommended and why.
UNDECIDED: dict[str, str] = {
    "bookings.provider.name": "keep: the business's own staff listing; ids are already anonymous",
    "events.reports.reason": "keep with event records for 2 years (owner 29 Nov), then delete",
    "events.orders.buyer_name": "the organiser's order of a cash sale; how long is not decided",
    "events.orders.buyer_phone": "same",
    "email_suppression.email": "keep: so that we do not write to it again, as the page says",
    "access_review.reason": "keep: the reviewer's decision text is a security record",
    "hr.leave_request.reason": "keep: the employer's leave record (owner 14 Nov: leave records untouched)",
    "hr.parking_permit.company_name": "keep: GAA's security record",
    "hr.parking_permit.vehicle_registration_no": "keep: GAA's security record",
    "hr.parking_permit.action_other_detail": "same",
    "hr.employee_document.title": "keep: the employer's staff file",
    "hr.employee_document.description": "same",
    "hr.employee_document.original_filename": "same",
    "hr.employee_document.object_key": "same",
    "hr.employee_document.issuing_authority": "same",
    "hr.employee_document.reference_number": "same",
    "hr.signed_document.signer_name": "keep: hash-protected employer evidence",
    "hr.signed_document.snapshot": "same",
    "hr.signed_document.pdf": "same",
    "hr.read_sign_receipt.signer_name": "keep: the employer's proof that the person was told (privacy/hr.md)",
}
UNDECIDED_AUDIT: dict[tuple[str, str], str] = {
    (
        "leave_request",
        "leave_request",
    ): "the leave address and reason stay; the phone copies are redacted (tests/hr/test_account_deletion_contact_details.py)",
    (
        "parking_permit",
        "parking_permit",
    ): "company, plate and the typed detail stay; the phone and the person's own name are redacted (tests/hr/test_account_deletion_contact_details.py)",
    ("employee_document", "employee_document"): "keep with the staff file",
    (
        "superuser_invitation",
        "superuser_invitation",
    ): "keep: why the right to manage Barrels itself was given is a security record",
    ("superuser_invitation", "account"): "same",
}

#: For a later change, which takes its entry out first. Empty is the normal state.
FOR_LATER: dict[str, str] = {}
FOR_LATER_AUDIT: dict[tuple[str, str], str] = {}


def _quoted(table: str) -> str:
    schema, _, name = table.rpartition(".")
    return f'"{schema}"."{name}"' if schema else f'"{name}"'


def _regex(needles: set[str]) -> str:
    """One case-insensitive POSIX pattern for the needles and the hex of their bytes."""
    parts = set(needles) | {n.encode().hex() for n in needles}
    return "|".join(re.sub(r"([^A-Za-z0-9])", r"\\\1", part) for part in sorted(parts))


async def marked_columns(session: AsyncSession, person: Person) -> set[str]:
    """Every ``table.column`` whose text holds the person's mark, a fixed-form value
    they were given (phone, date, network address) or the hex of their bytes."""
    pattern = _regex(person.needles)
    found: set[str] = set()
    for table in Base.metadata.sorted_tables:
        quoted = _quoted(table.fullname)
        hit = await session.scalar(
            text(f"SELECT 1 FROM {quoted} AS t WHERE t::text ~* :p LIMIT 1"),  # noqa: S608
            {"p": pattern},
        )
        if hit is None:
            continue
        for column in table.columns:
            hit = await session.scalar(
                text(
                    f'SELECT 1 FROM {quoted} AS t WHERE t."{column.name}"::text ~* :p LIMIT 1'  # noqa: S608
                ),
                {"p": pattern},
            )
            if hit is not None:
                found.add(f"{table.fullname}.{column.name}")
    return found


async def marked_audit(session: AsyncSession, person: Person) -> set[tuple[str, str]]:
    """The audit rows (entity type, record type) whose changes hold any value of the
    person: the mark, and the fixed-form phone, date and network address too."""
    rows = await session.execute(
        text(
            "SELECT DISTINCT entity_type, record_type FROM audit_entry "
            "WHERE changes::text ~* :p"
        ),
        {"p": _regex(person.needles)},
    )
    return {(entity, record) for entity, record in rows.all()}


#: Tables the mail worker rewrites when it runs (a sent row, a cleared payload); the
#: second person's rows there change, and only there.
WORKER_CHANGES = {"platform.outbox", "outbound_email"}


async def row_texts(
    session: AsyncSession, person: Person, tables: set[str]
) -> dict[str, list[str]]:
    """The text of every row of ``tables`` that holds a value of the person, sorted."""
    pattern = _regex(person.needles)
    found: dict[str, list[str]] = {}
    for table in sorted(tables):
        rows = await session.scalars(
            text(
                f"SELECT t::text FROM {_quoted(table)} AS t WHERE t::text ~* :p"  # noqa: S608
            ).bindparams(p=pattern)
        )
        found[table] = sorted(rows)
    return found


async def test_deleting_a_person_leaves_nothing_but_what_is_declared(
    db_async: AsyncSession,
    outbound_email_calls: list[dict[str, str]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(email_settings, "EMAILS_FROM_EMAIL", "noreply@example.com")
    monkeypatch.setattr(email_settings, "RESEND_API_KEY", "re_test")
    monkeypatch.setattr(email_settings, "EMAIL_RENDER_URL", None)
    first = await seed_person(db_async)
    second = await seed_person(db_async)
    db_async.expire_all()

    before_first = await marked_columns(db_async, first)
    before_second = await marked_columns(db_async, second)
    audit_before_second = await marked_audit(db_async, second)
    tables = {c.rpartition(".")[0] for c in before_second} - WORKER_CHANGES
    rows_before_second = await row_texts(db_async, second, tables)
    assert before_first == before_second
    for table in PERSON:
        assert any(c.startswith(f"{table}.") for c in before_first), table

    user = await db_async.get(User, first.user_id)
    assert user is not None
    await service.delete_user(session=db_async, user=user)
    db_async.expire_all()
    await _after_worker_steps(db_async)
    # Only the farewell goes to the deleted person; the second person's mail is theirs.
    assert [
        c["subject"] for c in outbound_email_calls if c["email_to"] == first.email
    ] == ["Your Barrels account was deleted"]

    left = await marked_columns(db_async, first)
    left_audit = await marked_audit(db_async, first)
    declared = set(KEPT) | set(UNDECIDED) | set(FOR_LATER)
    declared_audit = set(AUDIT_KEPT) | set(UNDECIDED_AUDIT) | set(FOR_LATER_AUDIT)

    audit_columns = {c for c in left if c.startswith("audit_entry.")}
    assert not (left - audit_columns - declared), (
        "Left after the deletion, and in no list: "
        f"{sorted(left - audit_columns - declared)}"
    )
    assert not (left_audit - declared_audit), (
        f"Audit rows left, and in no list: {sorted(left_audit - declared_audit)}"
    )
    needless = (declared - left) | (declared_audit - left_audit)
    assert not needless, f"Declared but nothing marked is there: {sorted(needless)}"

    # The second person is untouched: same places, same audit rows, account intact.
    # The drain sent the second person's queued mail, which clears its payload.
    assert await marked_columns(db_async, second) == before_second - {
        "platform.outbox.payload"
    }
    assert await marked_audit(db_async, second) == audit_before_second
    # Row by row, their text is what it was; only the worker's own tables moved.
    assert await row_texts(db_async, second, tables) == rows_before_second
    other = await db_async.get(User, second.user_id)
    assert other is not None
    assert other.is_active
    assert other.email == second.email


async def _after_worker_steps(session: AsyncSession) -> None:
    """What the worker runs after a deletion. The farewell mail waits in the outbox
    with the real address until it is sent; the drain sends it and clears the payload.
    The weather clean-up (``wxproducts.clear_draft_names``) needs the weather
    database, which this case does not read."""
    await outbox.drain(
        session,
        only_topics={outbox_handlers.EMAIL_SEND, notification_service.EMAIL_DELIVER},
        now=utc_now() + timedelta(days=1),
    )
    session.expire_all()


@pytest.mark.asyncio
async def test_invitation_audit_of_another_address_is_not_touched(
    db_async: AsyncSession,
) -> None:
    """The audit rows are found by the address, but only a row about exactly that address
    (case and spaces aside) is redacted, never one that merely contains it."""
    from sqlalchemy import select

    from src.audit.models import AuditEntry
    from src.audit.service import stage_entry
    from tests.factories import make_user

    user = await make_user(db_async)
    address = user.email
    longer = f"x{address}"
    for entity_id, value in (("a", address.upper()), ("b", longer)):
        stage_entry(
            db_async,
            entity_type="platform_organisation",
            entity_id=entity_id,
            record_type="organisation_invitation",
            record_id=entity_id,
            action="create",
            changes=[{"field": "email", "old": None, "new": value}],
        )
    await db_async.flush()

    await service.delete_user(session=db_async, user=user)

    rows = {
        r.entity_id: r.changes[0]["new"]
        for r in (
            await db_async.scalars(
                select(AuditEntry).where(
                    AuditEntry.record_type == "organisation_invitation"
                )
            )
        )
    }
    assert rows["a"] == "[redacted]"
    assert rows["b"] == longer


async def test_fixed_choice_columns_are_cleared(db_async: AsyncSession) -> None:
    """Columns that take only a fixed choice cannot carry a mark; this asserts them."""
    from sqlalchemy import select

    from src.hr.models import UserProfile

    person = await seed_person(db_async)
    user = await db_async.get(User, person.user_id)
    assert user is not None
    assert user.title is not None
    assert user.address_parish is not None

    await service.delete_user(session=db_async, user=user)
    db_async.expire_all()

    gone = await db_async.get(User, person.user_id)
    assert gone is not None
    assert gone.title is None
    assert gone.address_parish is None
    gender = await db_async.scalar(
        select(UserProfile.gender).where(UserProfile.user_id == person.user_id)
    )
    assert gender is None


async def test_a_late_step_that_fails_rolls_everything_back(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """If a step near the end of the deletion fails, nothing of it is kept: every row
    and audit value of the person is as it was, and the account is still active."""
    from src.organisations import members

    person = await seed_person(db_async)
    db_async.expire_all()
    tables = {c.rpartition(".")[0] for c in await marked_columns(db_async, person)}
    columns_before = await marked_columns(db_async, person)
    rows_before = await row_texts(db_async, person, tables)
    audit_before = await marked_audit(db_async, person)

    async def broken(*args: object, **kwargs: object) -> int:  # noqa: ARG001
        raise RuntimeError("a late step failed")

    monkeypatch.setattr(members, "erase_invitations_to", broken)
    user = await db_async.get(User, person.user_id)
    assert user is not None
    with pytest.raises(RuntimeError):
        await service.delete_user(session=db_async, user=user)
    await db_async.rollback()
    db_async.expire_all()

    assert await marked_columns(db_async, person) == columns_before
    assert await row_texts(db_async, person, tables) == rows_before
    assert await marked_audit(db_async, person) == audit_before
    still = await db_async.get(User, person.user_id)
    assert still is not None
    assert still.is_active
    assert still.email == person.email
