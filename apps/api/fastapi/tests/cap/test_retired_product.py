"""Advisory is no longer a warning product (owner decision, 22 Dec 2026).

Staff cannot create or edit a warning with it. Records that already carry it,
and warnings imported from other services, keep working.
"""

import uuid

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from src.cap import catalogue, profile_draft
from src.cap import service as cap_service
from src.cap.exceptions import CapValidationFailedError
from src.cap.models import CapAlert, CapInfo, CapLifecycleState
from src.cap.schemas import (
    CapAlertAction,
    CapAlertCreate,
    CapAlertPublic,
    CapAlertUpdate,
    CapPublishAction,
)
from src.hazard_library import profiles
from src.hazard_library.levels import GmsProduct
from src.hazard_library.schemas import CapProfileDraftRequest, CapProfileSave
from tests.factories import make_user
from tests.hazard_library.test_profiles import definition

from .test_cap_state_machine import (
    _VALID_PAYLOAD_DICT,
    _create_alert_for_test,
    _publish_approved,
)

ADVISORY = [
    {"value_name": "GMS:product", "value": "Advisory"},
    {"value_name": "awareness_level", "value": "1; green; Minor"},
]


def _payload(parameters: list[dict[str, str]]) -> dict:
    info = {**_VALID_PAYLOAD_DICT["info"][0], "severity": "Minor"}
    return {
        **_VALID_PAYLOAD_DICT,
        "status": "Exercise",
        "info": [{**info, "parameters": parameters}],
    }


def _products(alert: CapAlertPublic) -> list[str]:
    return [
        parameter.value
        for info in alert.info
        for parameter in info.parameters
        if parameter.value_name == "GMS:product"
    ]


async def _store_advisory(
    db: AsyncSession, user: User, alert_id: uuid.UUID
) -> CapAlertPublic:
    info = (
        await db.execute(select(CapInfo).where(CapInfo.alert_id == alert_id))
    ).scalar_one()
    info.parameters = ADVISORY
    await db.commit()
    return await cap_service.get_alert(session=db, current_user=user, alert_id=alert_id)


async def _new_draft(db: AsyncSession, user: User) -> CapAlertPublic:
    await _create_alert_for_test(db, user)  # seeds the approval policy
    return await cap_service.create_alert(
        session=db, current_user=user, payload=CapAlertCreate(**_payload([]))
    )


async def _old_advisory(db: AsyncSession, user: User) -> CapAlertPublic:
    """A draft stored with Advisory before it was retired."""
    created = await _new_draft(db, user)
    return await _store_advisory(db, user, created.id)


async def _published_old_advisory(db: AsyncSession, user: User) -> CapAlertPublic:
    draft = await _new_draft(db, user)
    published, _ = await _publish_approved(
        session=db, current_user=user, alert_id=draft.id, payload=CapPublishAction()
    )
    return await _store_advisory(db, user, published.id)


def test_the_catalogue_offers_three_products() -> None:
    assert [product.value for product, _, _ in catalogue.product_rules()] == [
        "Outlook",
        "Watch",
        "Warning",
    ]


def test_small_craft_advisory_is_not_a_suggested_event() -> None:
    events = {event for group in catalogue.HAZARD_GROUPS for event in group.events}

    assert "Small Craft Advisory" not in events
    assert {"Rough Seas", "Hazardous Swell"} <= events


async def test_the_api_refuses_to_create_an_advisory_warning(
    async_client: httpx.AsyncClient,
    superuser_token_headers_async: dict[str, str],
) -> None:
    response = await async_client.post(
        "/api/v1/cap/alerts",
        headers=superuser_token_headers_async,
        json=_payload(ADVISORY),
    )

    assert response.status_code == 422, response.text
    assert "Outlook, Watch or Warning" in response.text
    assert "green GMS alert" in response.text


async def test_editing_a_draft_cannot_keep_or_choose_advisory(
    db_async: AsyncSession,
) -> None:
    user = await make_user(db_async, superuser=True)
    draft = await _old_advisory(db_async, user)

    with pytest.raises(CapValidationFailedError, match="GMS alert"):
        await cap_service.update_alert(
            session=db_async,
            current_user=user,
            alert_id=draft.id,
            payload=CapAlertUpdate(info=_payload(ADVISORY)["info"]),
        )

    updated = await cap_service.update_alert(
        session=db_async,
        current_user=user,
        alert_id=draft.id,
        payload=CapAlertUpdate(
            info=_payload([{"value_name": "GMS:product", "value": "Outlook"}])["info"]
        ),
    )
    assert _products(updated) == ["Outlook"]


async def test_an_old_advisory_warning_can_be_read_and_cancelled(
    db_async: AsyncSession,
) -> None:
    user = await make_user(db_async, superuser=True)
    published = await _published_old_advisory(db_async, user)
    assert _products(published) == ["Advisory"]

    cancelled = await cap_service.cancel_alert(
        session=db_async,
        current_user=user,
        alert_id=published.id,
        payload=CapAlertAction(note="Seas have eased"),
    )

    assert cancelled.lifecycle_state == CapLifecycleState.CANCELLED
    assert _products(cancelled) == ["Advisory"]
    stored = await db_async.get(CapAlert, published.id)
    assert stored is not None


async def test_copies_of_an_old_advisory_leave_the_product_to_be_chosen(
    db_async: AsyncSession,
) -> None:
    user = await make_user(db_async, superuser=True)
    published = await _published_old_advisory(db_async, user)

    update, _ = await cap_service.issue_update(
        session=db_async, current_user=user, alert_id=published.id
    )
    copy = await cap_service.duplicate_alert(
        session=db_async, current_user=user, alert_id=published.id
    )

    assert _products(update) == []
    assert _products(copy) == []


async def test_an_imported_advisory_warning_is_unaffected(
    db_async: AsyncSession,
) -> None:
    user = await make_user(db_async, superuser=True)
    identifier = f"peer-{uuid.uuid4().hex}"
    xml = f"""<?xml version="1.0" encoding="UTF-8"?>
<alert xmlns="urn:oasis:names:tc:emergency:cap:1.2">
  <identifier>{identifier}</identifier><sender>peer@example.org</sender>
  <sent>2026-12-01T10:00:00-04:00</sent><status>Actual</status>
  <msgType>Alert</msgType><scope>Public</scope>
  <info><category>Met</category><event>Small Craft Advisory</event>
  <urgency>Expected</urgency><severity>Minor</severity><certainty>Likely</certainty>
  <headline>Small craft advisory</headline><description>Rough seas.</description>
  <parameter><valueName>GMS:product</valueName><value>Advisory</value></parameter>
  </info>
</alert>"""

    imported = await cap_service.import_alert(
        session=db_async, current_user=user, source="xml", value=xml
    )

    assert _products(imported) == ["Advisory"]


async def test_a_stored_advisory_template_is_readable_but_starts_no_warning(
    db_async: AsyncSession,
) -> None:
    author = await make_user(db_async, superuser=True)
    reviewer = await make_user(db_async, superuser=True)
    stored = definition(True).model_dump(mode="json")
    stored["templates"][0]["level"] = "Advisory"
    stored["subtypes"][0]["rules"][0]["level"] = "Advisory"
    saved = await profiles.save_version(
        db_async,
        author,
        f"test-{uuid.uuid4().hex}",
        CapProfileSave.model_validate({"definition": stored}),
    )
    approved = await profiles.approve(db_async, reviewer, saved.id)
    assert approved.definition.templates[0].level == GmsProduct.ADVISORY.value

    with pytest.raises(CapValidationFailedError, match="GMS alert"):
        await profile_draft.create_draft(
            db_async,
            author,
            approved.id,
            CapProfileDraftRequest(
                subtype="Flash Flood", level="Advisory", colour="green"
            ),
        )
