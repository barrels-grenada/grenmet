"""Download your data: what the file holds, and what it must never hold (#2921, #2732).

Two persons are marked in every place the database can hold a value about them
(``tests/personal_data/people.py``, ``export_extras.py``). The first person's export is
built and read as text. The marks of every exported place must be in it, no mark of the
second person, and no secret. A deleted account has no export; a person with nothing but
an account gets the account.
"""

import base64
import json
import threading
import uuid
from datetime import timedelta
from typing import Any, Literal
from unittest.mock import AsyncMock

import pytest
from sqlalchemy import event, insert, select, text, update
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import personal_data, personal_export, service
from src.auth.models import User
from src.bookings.models import Booking
from src.database import async_engine, async_session_factory
from src.events.models import Message, Order, Thread, Ticket
from src.notifications.models import Notification
from src.profile_images import personal_data as photo_data
from src.utils.datetime import utc_now
from tests.factories import make_user
from tests.personal_data.export_extras import Extras, seed_extras
from tests.personal_data.export_map import EXPORTED
from tests.personal_data.people import PICTURE, Person, seed_person

pytestmark = pytest.mark.asyncio


async def _two_persons(
    session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> tuple[Person, Person, Extras]:
    monkeypatch.setattr(photo_data, "read_photo", lambda _key: PICTURE)
    first = await seed_person(session)
    second = await seed_person(session)
    extras = await seed_extras(session, first, second)
    session.expire_all()
    return first, second, extras


async def _export_text(session: AsyncSession, person: Person) -> tuple[dict, str]:
    made = await personal_export.build_export(session, user_id=person.user_id)
    return made, json.dumps(made, ensure_ascii=False)


def _table_column(place: str) -> str:
    return place.partition("[")[0]


async def test_every_exported_place_is_in_the_file(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    first, _, extras = await _two_persons(db_async, monkeypatch)
    _, dump = await _export_text(db_async, first)
    places = {**first.places, **extras.places}
    missing = []
    for place, value in places.items():
        table, _, column = _table_column(place).rpartition(".")
        exported = column in EXPORTED.get(table, ()) or place in extras.places
        if exported and value not in dump:
            missing.append(place)
    assert not missing, f"Exported, and not found in the file: {sorted(missing)}"


async def test_nothing_of_the_second_person_is_in_the_file(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    first, second, _ = await _two_persons(db_async, monkeypatch)
    _, dump = await _export_text(db_async, first)
    found = [n for n in second.needles if n in dump]
    assert not found, f"Marks of another person in the file: {found}"
    for other_id in (str(second.user_id), second.contact_id, second.organisation_id):
        assert other_id not in dump


async def test_no_secret_is_in_the_file(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    first, _, extras = await _two_persons(db_async, monkeypatch)
    _, dump = await _export_text(db_async, first)
    assert extras.secrets
    leaked = [s for s in extras.secrets if s in dump]
    assert not leaked, f"Secrets in the file: {leaked}"
    # Put the secrets in as text too, so a base64 or hex copy would show.
    assert first.places["user.known_device_keys"] not in dump
    for secret in extras.secrets:
        assert base64.b64encode(secret.encode()).decode() not in dump
        assert secret.encode().hex() not in dump


async def test_places_that_are_not_exported_are_not_in_the_file(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Every other marked value stays out, unless an exported place holds the same
    value; the account's own address is in the file whichever table also holds it."""
    first, _, extras = await _two_persons(db_async, monkeypatch)
    _, dump = await _export_text(db_async, first)
    places = {**first.places, **extras.places}
    exported_values = {
        value
        for place, value in places.items()
        if place in extras.places
        or _table_column(place).rpartition(".")[2]
        in EXPORTED.get(_table_column(place).rpartition(".")[0], ())
    }
    leaked = [
        place
        for place, value in places.items()
        if value not in (first.mark, first.email)
        and value not in exported_values
        and value in dump
    ]
    assert not leaked, f"Declared out of the export, and in the file: {sorted(leaked)}"


async def test_the_file_says_what_is_not_in_it_and_whom_to_ask(
    db_async: AsyncSession,
) -> None:
    user = await make_user(db_async)
    made = await personal_export.build_export(db_async, user_id=user.id)
    assert made["made_at"].endswith("Z")
    reasons = made["not_included"]
    assert reasons
    for item in reasons:
        assert item["what"]
        assert item["why"]
        assert item["ask"]
    text_of_it = json.dumps(reasons)
    assert "HR team" in text_of_it
    assert "private notes" in text_of_it
    # Never "everything": the file names what else there is, and where to ask for it.
    assert "verything" not in json.dumps(made)
    for phrase in (
        "not linked to your account",
        "My bookings",
        "before the business's record was linked to your account",
        "sent through a contact form",
        "typed with a booking",
        "Reports and blocks that other people made about you",
        "except the day a business marked a deposit as received",
        "safety checks",
    ):
        assert phrase in text_of_it, phrase


async def test_the_photo_is_in_the_file_with_its_description(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    first, _, _ = await _two_persons(db_async, monkeypatch)
    made, _ = await _export_text(db_async, first)
    section = next(s for s in made["sections"] if s["key"] == "photo")
    row = section["rows"][0]
    assert base64.b64decode(row["file_base64"]) == PICTURE
    assert row["alt_text"] == first.places["user_image.alt_text"]
    assert row["content_type"] == "image/webp"


async def test_a_photo_that_cannot_be_read_is_named_not_dropped(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    first, _, _ = await _two_persons(db_async, monkeypatch)
    monkeypatch.setattr(photo_data, "read_photo", lambda _key: None)
    made, _ = await _export_text(db_async, first)
    row = next(s for s in made["sections"] if s["key"] == "photo")["rows"][0]
    assert row["file_base64"] is None
    assert row["alt_text"] == first.places["user_image.alt_text"]
    assert "could not be read" in row["file_note"]


async def test_a_session_has_its_app_browser_address_and_times_but_no_token(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    first, _, _ = await _two_persons(db_async, monkeypatch)
    made, dump = await _export_text(db_async, first)
    rows = next(s for s in made["sections"] if s["key"] == "sessions")["rows"]
    assert rows[0]["ip_address"] == first.places["session.ip_address"]
    assert rows[0]["last_used_at"].endswith("Z")
    assert "session_token" not in dump


async def test_an_unverified_address_finds_no_list_or_form_rows(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    first, _, _ = await _two_persons(db_async, monkeypatch)
    user = await db_async.get(User, first.user_id)
    assert user is not None
    user.email_verified_at = None
    await db_async.commit()
    db_async.expire_all()
    made, dump = await _export_text(db_async, first)
    keys = {s["key"] for s in made["sections"]}
    assert "mailing_lists" not in keys
    assert first.places["contact_message.subject"] not in dump
    assert first.places["contact_data_request.purpose"] not in dump


async def test_a_verified_address_finds_its_confirmed_list_rows_and_no_forms(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    first, _, _ = await _two_persons(db_async, monkeypatch)
    made, dump = await _export_text(db_async, first)
    keys = {s["key"] for s in made["sections"]}
    assert "mailing_lists" in keys
    assert not keys & {"contact_messages", "data_requests"}
    assert first.places["contact_message.message"] not in dump


async def test_an_organisations_own_records_and_ended_sign_ins_are_not_in_the_file(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The file says these are not in it, so they are not: the uploads and access keys
    belong to the organisation; an ended sign-in is not a live one."""
    first, _, extras = await _two_persons(db_async, monkeypatch)
    made, dump = await _export_text(db_async, first)
    assert extras.kept_out
    assert not [v for v in extras.kept_out if v in dump]
    keys = {s["key"] for s in made["sections"]}
    assert not keys & {"uploads", "api_keys"}
    said = json.dumps(made["not_included"])
    for phrase in ("uploaded", "access keys", "ended", "verified"):
        assert phrase in said, phrase


async def test_the_photo_is_read_after_every_read_of_the_database(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    first, _, _ = await _two_persons(db_async, monkeypatch)
    seen: list[str] = []

    def storage_double(_key: str) -> bytes:
        seen.append("photo")
        return PICTURE

    def record(_conn: Any, _cursor: Any, statement: str, *_args: Any) -> None:
        seen.append(statement)

    monkeypatch.setattr(photo_data, "read_photo", storage_double)
    engine = async_engine.sync_engine
    event.listen(engine, "before_cursor_execute", record)
    try:
        await _export_text(db_async, first)
    finally:
        event.remove(engine, "before_cursor_execute", record)
    assert seen.count("photo") == 1
    assert seen[-1] == "photo", "a section read the database after the photo"


async def test_the_staffing_list_of_a_business_is_not_in_the_file(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    first, _, _ = await _two_persons(db_async, monkeypatch)
    made, dump = await _export_text(db_async, first)
    assert "booking_provider" not in {s["key"] for s in made["sections"]}
    assert first.places["bookings.provider.name"] not in dump
    assert "staff" in json.dumps(made["not_included"])


async def test_ticket_counts_include_empty_orders(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    first, _, _ = await _two_persons(db_async, monkeypatch)
    ticket = (
        await db_async.scalars(select(Ticket).where(Ticket.user_id == first.user_id))
    ).one()
    db_async.add(Order(listing_id=ticket.listing_id, user_id=first.user_id))
    db_async.add(
        Ticket(
            order_id=ticket.order_id,
            listing_id=ticket.listing_id,
            tier_id=ticket.tier_id,
            user_id=first.user_id,
            code="second",
        )
    )
    await db_async.flush()
    made, _ = await _export_text(db_async, first)
    orders = next(s["rows"] for s in made["sections"] if s["key"] == "event_orders")
    assert sorted(row["tickets"] for row in orders) == [0, 2]


async def test_an_event_order_has_no_money_and_a_ticket_has_no_code(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    first, _, _ = await _two_persons(db_async, monkeypatch)
    made, dump = await _export_text(db_async, first)
    sections = {s["key"]: s["rows"] for s in made["sections"]}
    order = sections["event_orders"][0]
    assert set(order) == {"event", "tickets", "status", "ordered_at"}
    assert order["tickets"] == 1
    ticket = sections["event_tickets"][0]
    assert set(ticket) == {
        "event",
        "ticket_type",
        "status",
        "issued_at",
        "admitted_at",
        "cancelled_at",
    }
    assert ticket["admitted_at"].endswith("Z")
    assert "50.00" not in dump
    assert "organiser" in json.dumps(made["not_included"])


async def test_an_ended_session_by_idle_or_total_time_is_not_in_the_file(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    first, _, _ = await _two_persons(db_async, monkeypatch)
    _, dump = await _export_text(db_async, first)
    assert first.mark in dump
    for place in ("session.idle", "session.too_long"):
        assert f"{first.mark}.{place}" not in dump


async def test_what_an_app_reads_comes_from_the_grants_not_from_the_screen(
    db_async: AsyncSession,
) -> None:
    from src.auth import app_consent
    from src.auth.apps import all_apps
    from src.auth.models import AppConnection, AppFieldGrant

    app = next(a for a in all_apps() if app_consent.applies(a))
    user = await make_user(db_async)
    connection = AppConnection(
        user_id=user.id,
        app_key=app.key,
        source="account",
        consent_fields="9:name,email,photo,phone",  # what a screen once showed
        consented_at=utc_now(),
    )
    db_async.add(connection)
    await db_async.flush()
    # A grant for a field the app does not declare reads nothing.
    db_async.add(AppFieldGrant(connection_id=connection.id, field="phone"))
    await db_async.commit()
    made = await personal_export.build_export(db_async, user_id=user.id)
    row = next(s for s in made["sections"] if s["key"] == "connected_apps")["rows"][0]
    expected = [
        *app_consent.DEFAULT_FIELDS,
        *(f for f in ("phone",) if f in app.profile_fields),
    ]
    assert row["fields_read"] == expected
    assert "fields_shared" not in row
    assert row["field_grants"][0]["field"] == "phone"


async def test_a_deposit_held_by_the_business_shows_who_collects_it(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    first, _, _ = await _two_persons(db_async, monkeypatch)
    made, _ = await _export_text(db_async, first)
    row = next(s for s in made["sections"] if s["key"] == "bookings")["rows"][0]
    assert row["deposit_asked_by_the_business"] == "15.00 XCD"
    assert row["deposit_due_online"] is None
    assert row["who_collects_the_deposit"] == "the business"


async def test_a_deposit_that_was_never_paid_is_not_called_paid(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The hold ran out before the customer paid: the file must not read as a receipt."""
    first, _, _ = await _two_persons(db_async, monkeypatch)
    await db_async.execute(
        update(Booking)
        .where(Booking.organisation_id == first.organisation_id)
        .values(
            deposit_minor=2000,
            deposit_to_business_minor=0,
            status="cancelled",
            cancel_reason="Deposit not paid in time",
        )
    )
    await db_async.commit()
    made, _ = await _export_text(db_async, first)
    section = next(s for s in made["sections"] if s["key"] == "bookings")
    row = section["rows"][0]
    assert row["deposit_due_online"] == "20.00 XCD"
    assert row["deposit_asked_by_the_business"] is None
    assert not [name for name in row if "paid" in name or "collected" in name]
    assert "not a receipt" in section["note"]


async def test_waiting_list_times_name_the_business_time_zone(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    first, _, _ = await _two_persons(db_async, monkeypatch)
    made, _ = await _export_text(db_async, first)
    row = next(s for s in made["sections"] if s["key"] == "booking_waiting_lists")[
        "rows"
    ][0]
    assert row["time_zone"] == "America/Grenada"


async def test_two_step_sign_in_follows_the_second_factor_helper(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    from cryptography.fernet import Fernet

    from src.auth import totp
    from src.auth.config import auth_settings

    monkeypatch.setattr(
        auth_settings, "AUTH_TOTP_ENCRYPTION_KEYS", [Fernet.generate_key().decode()]
    )
    first, _, _ = await _two_persons(db_async, monkeypatch)
    user = await db_async.get(User, first.user_id)
    assert user is not None
    # The switch on, but no usable secret: not a second factor.
    user.totp_enabled = True
    user.totp_secret = "plain"
    await db_async.commit()
    made, _ = await _export_text(db_async, first)
    assert made["sections"][0]["rows"][0]["two_step_sign_in"] is False
    user.totp_secret = totp.encrypt_secret("JBSWY3DPEHPK3PXP")
    await db_async.commit()
    made, _ = await _export_text(db_async, first)
    assert made["sections"][0]["rows"][0]["two_step_sign_in"] is True


async def test_only_notices_shown_in_the_bell_are_listed(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    first, _, _ = await _two_persons(db_async, monkeypatch)
    made, _ = await _export_text(db_async, first)
    kinds = {
        r["kind"]
        for r in next(s for s in made["sections"] if s["key"] == "notifications")[
            "rows"
        ]
    }
    assert "seed" in kinds
    assert "quiet.only" not in kinds


async def test_a_leaderboard_names_its_organisation(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    first, _, extras = await _two_persons(db_async, monkeypatch)
    made, _ = await _export_text(db_async, first)
    row = next(s for s in made["sections"] if s["key"] == "leaderboards")["rows"][0]
    assert row["name"] == extras.places["organisation.name"]


async def test_a_waiting_list_window_is_a_time_of_day(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    first, _, _ = await _two_persons(db_async, monkeypatch)
    made, _ = await _export_text(db_async, first)
    row = next(s for s in made["sections"] if s["key"] == "booking_waiting_lists")[
        "rows"
    ][0]
    assert (row["from_time"], row["to_time"]) == ("09:00", "12:00")


async def test_the_text_typed_with_a_booking_is_not_in_the_file(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    first, _, _ = await _two_persons(db_async, monkeypatch)
    made, dump = await _export_text(db_async, first)
    row = next(s for s in made["sections"] if s["key"] == "bookings")["rows"][0]
    for place in ("notes", "booked_name", "cancel_reason"):
        assert first.places[f"bookings.booking.{place}"] not in dump
    assert not {"note_on_the_booking", "name_on_booking", "reason_given"} & set(row)


async def test_a_mailing_list_row_with_no_hash_is_found_by_the_verified_address(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    from src.subscriptions.models import ListSubscription

    first, _, _ = await _two_persons(db_async, monkeypatch)
    db_async.add(
        ListSubscription(
            list_key="oldlist",
            email=f"  {first.email.upper()} ",
            email_hash=None,
            status="confirmed",
            confirmed_at=utc_now(),
        )
    )
    await db_async.commit()
    made, _ = await _export_text(db_async, first)
    lists = {
        r["list"]
        for r in next(s for s in made["sections"] if s["key"] == "mailing_lists")[
            "rows"
        ]
    }
    assert {"oldlist", "newsletter"} <= lists


async def _signed_in(_session: AsyncSession, _user: User) -> None:
    """The sign-in check of the route, which the route tests cover."""


async def test_a_deletion_that_ends_while_the_download_waits_gives_no_file(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The account object was loaded before the deletion: the file is made from what
    the database says after the lock, and nothing is written for a deleted account."""
    from src.audit.models import AuditEntry

    first, _, _ = await _two_persons(db_async, monkeypatch)
    stale = await db_async.get(User, first.user_id)
    assert stale is not None
    await db_async.execute(
        update(User)
        .where(User.id == first.user_id)
        .values(email="deleted-abc@example.com", is_active=False)
        .execution_options(synchronize_session=False)
    )
    with pytest.raises(personal_export.NoExportForDeletedAccountError):
        await personal_export.make_download(
            db_async,
            user=stale,
            file_format="json",
            still_authorized=_signed_in,
            is_disconnected=AsyncMock(return_value=False),
        )
    rows = list(
        await db_async.scalars(
            select(AuditEntry).where(AuditEntry.record_type == "personal_export")
        )
    )
    assert rows == []


async def test_the_file_matches_its_published_description(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    from src.auth.schemas import PersonalExportFile

    first, _, _ = await _two_persons(db_async, monkeypatch)
    made, _ = await _export_text(db_async, first)
    described = PersonalExportFile.model_validate(made)
    assert described.sections[0].key == "account"
    assert described.sections[0].rows[0]["email"] == first.email
    assert described.not_included


async def test_roles_held_include_plain_ones_and_say_so(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    first, _, extras = await _two_persons(db_async, monkeypatch)
    made, _ = await _export_text(db_async, first)
    section = next(s for s in made["sections"] if s["key"] == "roles")
    assert section["title"] == "Roles you hold or held"
    assert extras.places["role.plain"] in {r["role"] for r in section["rows"]}


async def test_a_notice_about_somebody_else_gives_only_its_kind_and_times(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A notice for the person can name another person (a colleague's leave): the
    file has the kind and the times, no title, no body and no link."""
    first, second, _ = await _two_persons(db_async, monkeypatch)
    db_async.add(
        Notification(
            recipient_user_id=first.user_id,
            event_key="leave.requested",
            title=f"{second.mark} asks for leave",
            body=f"{second.mark} - {second.places['user.last_name']}",
            link_path=f"/people/{second.mark}",
        )
    )
    await db_async.commit()
    made, dump = await _export_text(db_async, first)
    assert second.mark not in dump
    assert first.places["notification.title"] not in dump
    section = next(s for s in made["sections"] if s["key"] == "notifications")
    assert "read them in the app" in section["note"]
    assert {"leave.requested", "seed"} <= {r["kind"] for r in section["rows"]}
    assert all(set(r) == {"kind", "sent_at", "read_at"} for r in section["rows"])


async def test_the_photo_is_read_with_no_database_transaction_open(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    from src.db_io import assert_no_open_transaction

    first, _, _ = await _two_persons(db_async, monkeypatch)

    def storage_double(_key: str) -> bytes:
        assert_no_open_transaction(db_async)
        return PICTURE

    monkeypatch.setattr(photo_data, "read_photo", storage_double)
    made, _ = await _export_text(db_async, first)
    assert any(s["key"] == "photo" for s in made["sections"])


@pytest.mark.parametrize("file_format", ["json", "html"])
async def test_the_file_is_written_out_in_a_thread_after_the_account_is_let_go(
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    file_format: Literal["json", "html"],
) -> None:
    """A long history takes a moment to write out. Meanwhile this process answers others,
    and the account and its database connection are free (no photo ends it earlier)."""
    user = await make_user(db_async)
    here = threading.get_ident()
    written = personal_export._written
    seen: list[tuple[bool, bool]] = []

    def watched(
        made: dict[str, Any], form: Literal["json", "html"]
    ) -> personal_export.Download:
        seen.append((threading.get_ident() == here, db_async.in_transaction()))
        return written(made, form)

    monkeypatch.setattr(personal_export, "_written", watched)
    download = await personal_export.make_download(
        db_async,
        user=user,
        file_format=file_format,
        still_authorized=_signed_in,
        is_disconnected=AsyncMock(return_value=False),
    )
    assert seen == [(False, False)]
    assert download is not None
    assert user.email.encode() in download.content


async def test_a_notice_is_saved_while_a_file_is_made_and_a_deletion_waits(
    db_async: AsyncSession,
) -> None:
    """The lock on the account holds back a second download and a deletion, not a row
    that only points at the account."""
    user = await make_user(db_async)
    user_id = user.id
    await personal_export.require_download_allowed(db_async, user)
    async with async_session_factory() as other:
        await other.execute(text("SET LOCAL lock_timeout = '500ms'"))
        other.add(Notification(recipient_user_id=user_id, event_key="seed", title="t"))
        await other.commit()
    async with async_session_factory() as other:
        with pytest.raises(DBAPIError):
            await other.execute(
                select(User.id).where(User.id == user_id).with_for_update(nowait=True)
            )
    await db_async.rollback()


async def test_a_connection_gift_and_thread_name_nobody_else(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    first, second, _ = await _two_persons(db_async, monkeypatch)
    made, dump = await _export_text(db_async, first)
    sections = {s["key"]: s["rows"] for s in made["sections"]}
    assert sections["connections"][0]["direction"] == "sent"
    assert sections["connections"][0]["status"] == "accepted"
    assert sections["gifts"][0]["direction"] == "sent"
    # The block that the other person made is not told to the person.
    assert len(sections["blocks"]) == 1
    assert sections["blocks"][0]["made_at"].endswith("Z")
    assert second.places["events.member_profiles.handle"] not in dump
    assert second.places["user.first_name"] not in dump


async def test_a_deleted_account_has_no_export(db_async: AsyncSession) -> None:
    user = await make_user(db_async)
    user_id = user.id
    await service.delete_user(session=db_async, user=user)
    db_async.expire_all()
    with pytest.raises(personal_export.NoExportForDeletedAccountError):
        await personal_export.build_export(db_async, user_id=user_id)


async def test_an_unknown_account_has_no_export(db_async: AsyncSession) -> None:
    with pytest.raises(personal_export.NoExportForDeletedAccountError):
        await personal_export.build_export(db_async, user_id=uuid.uuid4())


async def test_a_person_with_nothing_but_an_account_gets_the_account_only(
    db_async: AsyncSession,
) -> None:
    user = await make_user(db_async)
    made = await personal_export.build_export(db_async, user_id=user.id)
    keys = [s["key"] for s in made["sections"]]
    assert keys[0] == "account"
    assert set(keys) <= {"account", "terms", "sign_in_methods"}, keys
    assert all(s["rows"] for s in made["sections"])
    account = made["sections"][0]["rows"][0]
    assert account["email"] == user.email
    assert account["two_step_sign_in"] is False
    assert "hashed_password" not in json.dumps(made)


async def test_long_sections_are_read_in_pages_from_the_database(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    first, _, _ = await _two_persons(db_async, monkeypatch)
    monkeypatch.setattr(personal_data, "PAGE_SIZE", 3)
    thread = Thread(kind="group")
    db_async.add(thread)
    await db_async.flush()
    now = utc_now()
    await db_async.execute(
        insert(Message),
        [
            {
                "thread_id": thread.id,
                "author_id": first.user_id,
                "body": f"page-{i:02d}",
                "sent_at": now + timedelta(seconds=i),
            }
            for i in range(10)
        ],
    )
    await db_async.commit()
    seen: list[str] = []

    def record(_conn: Any, _cursor: Any, statement: str, *_args: Any) -> None:
        if "FROM events.messages" in statement:
            seen.append(statement)

    engine = db_async.get_bind()
    event.listen(engine, "before_cursor_execute", record)
    try:
        made, _ = await _export_text(db_async, first)
    finally:
        event.remove(engine, "before_cursor_execute", record)
    rows = next(s for s in made["sections"] if s["key"] == "messages")["rows"]
    bodies = {r["body"] for r in rows}
    assert {f"page-{i:02d}" for i in range(10)} <= bodies
    assert seen
    # One statement, read from a cursor three rows at a time: no offset, no new query
    # per page.
    assert len(seen) == 1
    assert not any("OFFSET" in s for s in seen)


async def test_the_file_is_built_when_asked_not_taken_from_a_stored_copy(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    first, _, _ = await _two_persons(db_async, monkeypatch)
    await db_async.execute(
        text('UPDATE "user" SET first_name = :n WHERE id = :i'),
        {"n": "Renamed", "i": first.user_id},
    )
    await db_async.commit()
    db_async.expire_all()
    made, _ = await _export_text(db_async, first)
    assert made["sections"][0]["rows"][0]["first_name"] == "Renamed"
