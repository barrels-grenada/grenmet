"""Guards for the next column and the next table: in the download, or said to be left out.

``tests/personal_data/export_map.py`` answers "in the export?" for each column of each
table declared ``person`` in ``tests/personal_data/map.py``. A column in both lists, or in
neither, fails here. The fix is never to loosen this test: say which, and add the export
to the domain's ``personal_data.py``. Any other table of the main database that points at
an account is read by the download or named for the person in the last part of the file, and
the page of the account app says the same as the file.
"""

import importlib
import re
from pathlib import Path

import sqlalchemy as sa

from src.auth.personal_export import NOT_INCLUDED
from src.domains import DOMAINS
from src.model_registry import import_all_models
from src.orm import Base
from tests.personal_data.export_map import EXPORTED, NAMED_IN_THE_FILE, NOT_EXPORTED
from tests.personal_data.map import PERSON

PAGE = (
    Path(__file__).parents[5] / "apps/web/account/src/app/your-data/page.tsx"
).read_text()

#: Words that begin an entry of ``NOT_INCLUDED`` -> what the page says about it.
ON_THE_PAGE = {
    "Passwords, sign-in codes": "Passwords, sign-in codes, authenticator secrets",
    "Records kept by your employer": "Records your employer keeps",
    "A business's private notes": "the remarks its staff wrote about your bookings",
    "Notes, names and reasons typed with a booking": "Notes, names and reasons typed with a booking",
    "Messages and data requests sent through a contact form": "Messages and data requests sent through a contact form, and request forms such as lost property or assistance",
    "The organisation's own records of its work": "The organisation's own records of its work, such as work orders",
    "Your saved stop, your check-ins": "Your saved stop, your check-ins and your undone check-ins on the staff bus, and the runs you drove",
    "Safety reports sent without signing in": "Safety reports sent without signing in",
    "Mailing lists that are not confirmed": "Mailing lists that are not confirmed",
    "Bookings and business records that are not linked": "that are not linked to your account",
    "Bookings and business records from before": "before the business's record was linked to your account",
    "The payments themselves": "What you paid for tickets or as a deposit",
    "Files you uploaded": "Files and records that belong to an organisation",
    "An organisation's own records": "Files and records that belong to an organisation",
    "Visit records kept under your account number": "Visit records kept under your account number from your use of Events while signed in",
    "Sign-ins that have ended": "Sign-ins that have ended",
    "Anything found only by your email address": "an email address you have not verified",
    "The words of a notice": "The words of a notice",
    "Security and audit records": "Security and audit records",
    "Reports and blocks that other people made": "Reports and blocks that other people made about you",
    "Who the other person is": "Who the other person is",
}

#: A column that holds an account's id with no foreign key, as in the tables of Events.
ACCOUNT_ID = re.compile(
    r"(^|_)(user|actor|author|staff|reporter|requester|addressee|blocker|blocked)_id$"
    r"|_by$"
)


def _points_at_a_person(table: sa.Table) -> bool:
    for column in table.columns:
        targets = {key.target_fullname for key in column.foreign_keys}
        if targets & {"user.id", "org.contact.id", "bookings.customer.id"}:
            return True
        if (
            not targets
            and isinstance(column.type, sa.Uuid)
            and ACCOUNT_ID.search(column.name)
        ):
            return True
    return False


def _read_by_the_download() -> set[str]:
    """The tables whose model a domain's ``personal_data`` module works with."""
    found: set[str] = set()
    for domain in DOMAINS:
        if domain.personal_data is not None:
            module = importlib.import_module(domain.personal_data.partition(":")[0])
            found |= {
                model.__table__.fullname
                for model in vars(module).values()
                if hasattr(model, "__table__")
            }
    return found


def test_every_person_column_is_in_the_export_or_has_a_reason() -> None:
    unanswered = []
    for table, columns in PERSON.items():
        exported = set(EXPORTED.get(table, ()))
        for column in columns:
            declared_out = table in NOT_EXPORTED or f"{table}.{column}" in NOT_EXPORTED
            if (column in exported) == declared_out:
                unanswered.append(f"{table}.{column}")
    assert not unanswered, (
        f"Columns that are in both the export and the reasons, or in neither: "
        f"{sorted(unanswered)}. Say which in tests/personal_data/export_map.py "
        "(EXPORTED, or NOT_EXPORTED with the reason), and add the export in the "
        "domain's personal_data.py."
    )


def test_the_export_map_names_only_known_places() -> None:
    known = set(PERSON) | {
        f"{table}.{column}" for table, columns in PERSON.items() for column in columns
    }
    assert set(NOT_EXPORTED) <= known, sorted(set(NOT_EXPORTED) - known)
    assert set(EXPORTED) <= set(PERSON), sorted(set(EXPORTED) - set(PERSON))


def test_every_reason_is_a_sentence() -> None:
    for place, reason in NOT_EXPORTED.items():
        assert len(reason.split()) >= 4, place


def test_every_table_that_points_at_a_person_is_read_or_named_in_the_file() -> None:
    import_all_models()
    read = _read_by_the_download()
    named = {place for places in NAMED_IN_THE_FILE.values() for place in places}
    pointing = [t for t in Base.metadata.sorted_tables if _points_at_a_person(t)]
    unanswered = [
        t.fullname
        for t in pointing
        if t.fullname not in read and not {t.fullname, t.schema} & named
    ]
    assert not unanswered, (
        f"Tables that point at an account, and that the download neither reads nor "
        f"names: {unanswered}. Export them in the domain's personal_data.py, or say in "
        "personal_export.NOT_INCLUDED that they are left out, and place them in "
        "NAMED_IN_THE_FILE (tests/personal_data/export_map.py)."
    )
    unread = {t.fullname for t in pointing} - read
    known = unread | {t.schema for t in pointing if t.fullname in unread}
    assert named <= known, f"Not a table the file leaves out: {sorted(named - known)}"


def test_the_file_has_the_words_that_stand_for_each_table() -> None:
    said = [item["what"] for item in NOT_INCLUDED]
    missing = [w for w in NAMED_IN_THE_FILE if not any(w in what for what in said)]
    assert not missing


def test_the_page_names_everything_that_the_file_leaves_out() -> None:
    for item in NOT_INCLUDED:
        words = [
            page
            for begin, page in ON_THE_PAGE.items()
            if item["what"].startswith(begin)
        ]
        assert len(words) == 1, f"Say this on the page too: {item['what']}"
        assert words[0] in PAGE, words[0]
    assert len(ON_THE_PAGE) == len(NOT_INCLUDED)


def test_closed_account_instructions() -> None:
    for item in NOT_INCLUDED:
        if "app" in item["ask"]:
            assert "restore it first" in item["ask"]
    for text in (PAGE, str(NOT_INCLUDED)):
        assert "Ended roles show their end date." in text
        assert "Removed staff roles without dates are missing." in text
    # Only a signed-in person, whose account is open, reads the page.
    assert "restore it first" not in PAGE
