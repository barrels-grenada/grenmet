"""Products register what still copies an erased contact (#2873)."""

import pytest
import sqlalchemy as sa
from sqlalchemy.ext.asyncio import AsyncSession

from src.contacts import erasure_backfill, references


def test_bookings_and_events_register_their_copy_checks() -> None:
    # Registered when the product models are imported (with src.database).
    assert {check.name for check in references.copy_checks()} == {
        "booking_rows",
        "booking_event_rows",
        "deposit_audit_rows",
        "order_rows",
    }


def test_a_check_name_holds_one_check(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(references, "_COPY_CHECKS", {})

    async def count(_session: object, _ids: list[str]) -> int:
        return 0

    check = references.CopyCheck("demo", holds=lambda _id: sa.true(), count=count)
    references.register_copy_check(check)
    references.register_copy_check(check)

    assert references.copy_checks() == (check,)
    with pytest.raises(ValueError, match="already registered"):
        references.register_copy_check(
            references.CopyCheck("demo", holds=lambda _id: sa.true(), count=count)
        )


async def test_the_backfill_refuses_to_run_without_copy_checks(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    # No copy checks (product models not imported, so no erase hooks either) would
    # select nothing and read as success.
    monkeypatch.setattr(references, "_COPY_CHECKS", {})
    monkeypatch.setattr(references, "_REFERENCES", [])

    with pytest.raises(erasure_backfill.ErasureBackfillError, match="no copy check"):
        await erasure_backfill.backfill_erased_copies(db_async)
