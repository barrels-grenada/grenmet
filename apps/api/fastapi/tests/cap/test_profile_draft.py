"""Starting a CAP alert draft from a hazard profile version (``cap/profile_draft.py``).

The profile definitions and their lifecycle are tested in ``tests/hazard_library``.
"""

import uuid

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from src.cap import profile_draft
from src.cap.exceptions import CapStateError, CapValidationFailedError
from src.hazard_library import profiles
from src.hazard_library.models import CapHazardProfile
from src.hazard_library.schemas import CapProfileDraftRequest, CapProfileSave
from tests.hazard_library.test_profiles import definition
from tests.hazard_library.test_profiles import profile_session as profile_session


async def test_unapproved_profile_cannot_start_an_alert(
    profile_session: AsyncSession,
) -> None:
    author = User(id=uuid.uuid4(), is_superuser=True)
    first = await profiles.save_version(
        profile_session,
        author,
        f"test-{uuid.uuid4().hex}",
        CapProfileSave(definition=definition()),
    )
    with pytest.raises(CapStateError):
        await profile_draft.create_draft(
            profile_session,
            author,
            first.id,
            CapProfileDraftRequest(
                subtype="Flash Flood", level="Warning", colour="orange"
            ),
        )


async def test_approved_profile_starts_only_a_draft_with_version_provenance(
    profile_session: AsyncSession,
) -> None:
    from src.cap.models import CapJobEvent, CapLifecycleState
    from src.hazard_library.cap_codes import CapSeverity
    from tests.factories import make_user

    author = await make_user(profile_session, superuser=True)
    reviewer = await make_user(profile_session, superuser=True)
    saved = await profiles.save_version(
        profile_session,
        author,
        f"test-{uuid.uuid4().hex}",
        CapProfileSave(definition=definition(True)),
    )
    await profiles.approve(profile_session, reviewer, saved.id)
    alert = await profile_draft.create_draft(
        profile_session,
        author,
        saved.id,
        CapProfileDraftRequest(subtype="Flash Flood", level="Warning", colour="orange"),
    )
    assert alert.lifecycle_state == CapLifecycleState.DRAFT
    assert alert.info[0].event == "Flash Flood Warning"
    # The chosen colour sets CAP severity and travels as MeteoAlarm-style
    # parameters beside the profile provenance.
    assert alert.info[0].severity == CapSeverity.SEVERE
    assert alert.info[0].sender_name == "Test issuer"
    assert [(p.value_name, p.value) for p in alert.info[0].parameters] == [
        ("GMS:hazard-profile", f"{saved.key}:v1"),
        ("GMS:product", "Warning"),
        ("awareness_level", "3; orange; Severe"),
    ]
    jobs = await profile_session.execute(
        select(CapJobEvent).where(CapJobEvent.alert_id == alert.id)
    )
    assert list(jobs.scalars()) == []
    with pytest.raises(CapValidationFailedError):
        await profile_draft.create_draft(
            profile_session,
            author,
            saved.id,
            CapProfileDraftRequest(
                subtype="Earthquake", level="Warning", colour="orange"
            ),
        )


async def test_stored_draft_that_no_longer_fits_the_schema_still_answers_409(
    profile_session: AsyncSession,
) -> None:
    author = User(id=uuid.uuid4(), is_superuser=True)
    row = CapHazardProfile(
        key=f"test-{uuid.uuid4().hex}",
        version=1,
        definition={"unexpected": True},
        created_by=author.id,
    )
    profile_session.add(row)
    await profile_session.flush()
    with pytest.raises(CapStateError):
        await profile_draft.create_draft(
            profile_session,
            author,
            row.id,
            CapProfileDraftRequest(subtype="Heat", level="Outlook"),
        )


async def test_the_mounted_draft_route_starts_a_draft_with_profile_provenance(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    superuser_token_headers_async: dict[str, str],
) -> None:
    from tests.factories import make_user

    author = await make_user(db_async, superuser=True)
    reviewer = await make_user(db_async, superuser=True)
    saved = await profiles.save_version(
        db_async,
        author,
        f"test-{uuid.uuid4().hex}",
        CapProfileSave(definition=definition(True)),
    )
    approved = await profiles.approve(db_async, reviewer, saved.id)
    response = await async_client.post(
        f"/api/v1/cap/hazard-profiles/{approved.id}/draft",
        headers=superuser_token_headers_async,
        json={"subtype": "Flash Flood", "level": "Warning", "colour": "orange"},
    )
    assert response.status_code == 201, response.text
    alert = response.json()
    assert alert["lifecycle_state"] == "DRAFT"
    values = {p["value_name"]: p["value"] for p in alert["info"][0]["parameters"]}
    assert values["GMS:hazard-profile"] == f"{approved.key}:v{approved.version}"
    # An unknown profile id answers 404 through the same route.
    missing = await async_client.post(
        f"/api/v1/cap/hazard-profiles/{uuid.uuid4()}/draft",
        headers=superuser_token_headers_async,
        json={"subtype": "Flash Flood", "level": "Warning", "colour": "orange"},
    )
    assert missing.status_code == 404, missing.text


async def test_the_mounted_draft_route_refuses_a_user_without_cap_alert_create(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    normal_user_token_headers_async: dict[str, str],
) -> None:
    from tests.factories import make_user

    author = await make_user(db_async, superuser=True)
    reviewer = await make_user(db_async, superuser=True)
    saved = await profiles.save_version(
        db_async,
        author,
        f"test-{uuid.uuid4().hex}",
        CapProfileSave(definition=definition(True)),
    )
    approved = await profiles.approve(db_async, reviewer, saved.id)
    response = await async_client.post(
        f"/api/v1/cap/hazard-profiles/{approved.id}/draft",
        headers=normal_user_token_headers_async,
        json={"subtype": "Flash Flood", "level": "Warning", "colour": "orange"},
    )
    assert response.status_code == 403, response.text
