"""OASIS CAP event terms (OETv1.2) behind the cap-oasis-event-terms flag (#1308)."""

import re
from typing import Any, cast

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src.cap import service as cap_service
from src.cap.catalogue import HAZARD_GROUPS
from src.cap.event_term_map import (
    FALLBACK_TERM,
    OET_TERM_BY_EVENT,
    event_code_for,
    event_term_for,
)
from src.cap.event_terms import (
    OASIS_EVENT_TERMS,
    OET_CODE_BY_TERM,
    OET_TERM_BY_CODE,
    OET_VALUE_NAME,
)
from src.cap.models import CapLifecycleState, CapSnapshot
from src.cap.schemas import CapAlertAction, CapAlertCreate, CapPublishAction
from src.cap.xsd import cap_schema_errors
from src.feature_flags.keys import CAP_OASIS_EVENT_TERMS
from tests.cap.test_cap_state_machine import _VALID_PAYLOAD_DICT
from tests.cap.test_publish_time_and_oid import _approve, _policy
from tests.factories import make_user
from tests.payments.conftest import set_flag


def _payload(**info: Any) -> dict[str, Any]:
    first = cast(list[dict[str, Any]], _VALID_PAYLOAD_DICT["info"])[0]
    return {**_VALID_PAYLOAD_DICT, "info": [{**first, **info}]}


CODE_PATTERN = re.compile(r"^OET-\d{3}$")


def test_the_list_is_the_224_oasis_terms() -> None:
    assert len(OASIS_EVENT_TERMS) == 224
    assert len(OET_TERM_BY_CODE) == 224
    assert len(OET_CODE_BY_TERM) == 224
    assert OET_TERM_BY_CODE["OET-079"] == "flash flood"
    assert all(CODE_PATTERN.match(code) for code, _ in OASIS_EVENT_TERMS)


def test_every_catalogue_event_maps_to_a_listed_term() -> None:
    events = {event for group in HAZARD_GROUPS for event in group.events}
    assert events
    missing = {e for e in events if e.lower() not in OET_TERM_BY_EVENT}
    assert not missing
    for event in events:
        assert event_term_for(event) in OET_CODE_BY_TERM
    assert set(OET_TERM_BY_EVENT.values()) <= set(OET_CODE_BY_TERM)


def test_known_events_and_the_fallback() -> None:
    assert event_code_for("Flash Flood Warning") == "OET-079"
    assert event_code_for("  hurricane warning ") == "OET-106"
    assert event_code_for("Volcanic Eruption") == "OET-209"
    assert event_term_for("Something typed freehand") == FALLBACK_TERM
    assert event_code_for("Something typed freehand") == "OET-000"


async def _publish_xml(db: AsyncSession, event: str) -> str:
    await _policy(db)
    user = await make_user(db, superuser=True)
    payload = _payload(event=event)
    alert = await cap_service.create_alert(
        session=db, current_user=user, payload=CapAlertCreate.model_validate(payload)
    )
    await _approve(db, user, alert.id)
    _, snapshot = await cap_service.publish_alert(
        session=db,
        current_user=user,
        alert_id=alert.id,
        payload=CapPublishAction(),
    )
    row = await db.get(CapSnapshot, snapshot.id)
    assert row is not None
    return row.xml


async def test_flag_off_leaves_the_xml_without_an_event_code(
    db_async: AsyncSession,
) -> None:
    xml = await _publish_xml(db_async, "Flash Flood Warning")
    assert "eventCode" not in xml
    assert "<event>Flash Flood Warning</event>" in xml
    assert cap_schema_errors(xml) == []


async def test_flag_on_adds_a_valid_event_code_and_keeps_the_event_text(
    db_async: AsyncSession,
) -> None:
    await set_flag(db_async, CAP_OASIS_EVENT_TERMS, enabled=True)
    xml = await _publish_xml(db_async, "Flash Flood Warning")
    assert "<event>Flash Flood Warning</event>" in xml
    assert (
        f"<eventCode><valueName>{OET_VALUE_NAME}</valueName>"
        "<value>OET-079</value></eventCode>"
    ) in xml
    assert cap_schema_errors(xml) == []


async def test_flag_on_gives_a_free_text_event_the_other_event_term(
    db_async: AsyncSession,
) -> None:
    await set_flag(db_async, CAP_OASIS_EVENT_TERMS, enabled=True)
    xml = await _publish_xml(db_async, "Strange Local Happening")
    assert "<value>OET-000</value>" in xml
    assert cap_schema_errors(xml) == []


async def test_flag_on_keeps_a_code_the_forecaster_already_set(
    db_async: AsyncSession,
) -> None:
    await set_flag(db_async, CAP_OASIS_EVENT_TERMS, enabled=True)
    payload = _payload(
        event="Flash Flood Warning",
        event_codes=[{"value_name": OET_VALUE_NAME, "value": "OET-081"}],
    )
    await _policy(db_async)
    user = await make_user(db_async, superuser=True)
    alert = await cap_service.create_alert(
        session=db_async,
        current_user=user,
        payload=CapAlertCreate.model_validate(payload),
    )
    await _approve(db_async, user, alert.id)
    _, snapshot = await cap_service.publish_alert(
        session=db_async,
        current_user=user,
        alert_id=alert.id,
        payload=CapPublishAction(),
    )
    row = await db_async.get(CapSnapshot, snapshot.id)
    assert row is not None
    assert row.xml.count("<eventCode>") == 1
    assert "<value>OET-081</value>" in row.xml


async def test_a_disabled_flag_row_is_off(db_async: AsyncSession) -> None:
    await set_flag(db_async, CAP_OASIS_EVENT_TERMS, enabled=False)
    assert "eventCode" not in await _publish_xml(db_async, "Hail")


async def test_a_failing_flag_lookup_never_blocks_a_cancel(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    await _policy(db_async)
    admin = await make_user(db_async, superuser=True)
    alert = await cap_service.create_alert(
        session=db_async,
        current_user=admin,
        payload=CapAlertCreate.model_validate(_VALID_PAYLOAD_DICT),
    )
    await _approve(db_async, admin, alert.id)
    await cap_service.publish_alert(
        session=db_async,
        current_user=admin,
        alert_id=alert.id,
        payload=CapPublishAction(),
    )

    async def broken(*_args: object, **_kwargs: object) -> bool:
        raise RuntimeError("flag store unavailable")

    monkeypatch.setattr(cap_service, "is_flag_enabled", broken)
    cancelled = await cap_service.cancel_alert(
        session=db_async,
        current_user=admin,
        alert_id=alert.id,
        payload=CapAlertAction(note="false alarm"),
    )
    assert cancelled.lifecycle_state == CapLifecycleState.CANCELLED
