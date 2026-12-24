"""Submit, approve and publish act on the text that the person read (#4753).

The desk sends the ``content_version`` it read with the warning. When a colleague saved
an edit in the meantime, the API refuses with 409 and changes nothing. A change of state
is not an edit, a request without a version works as before, and cancel and expire
never compare.
"""

import asyncio
import uuid
from collections.abc import Awaitable, Callable
from typing import Any

import httpx
import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from src.baseline.models import ApprovalPolicy
from src.cap import service as cap_service
from src.cap.content_version import CONTENT_FIELDS, content_version
from src.cap.exceptions import CapAlertChangedError
from src.cap.models import CapAlert, CapAuditEvent, CapLifecycleState, CapSnapshot
from src.cap.schemas import (
    CapAlertAction,
    CapAlertCreate,
    CapAlertPublic,
    CapAlertPublicView,
    CapAlertUpdate,
    CapEmergencyPublish,
    CapPublishAction,
    CapWithdrawAction,
)
from src.database import async_session_factory
from tests.cap.test_cap_state_machine import _VALID_PAYLOAD_DICT
from tests.factories import make_user
from tests.utils.lock_waits import wait_until_blocked

# Fields of the staff answer that say nothing about what the warning tells people:
# who did what and when, what is derived from the content, and how it was sent out.
# ``sent`` is set by the publish itself.
SAYS_NOTHING = {
    "id",
    "schema_conformant",
    "schema_error",
    "import_source",
    "sent",
    "lifecycle_state",
    "allowed_actions",
    "self_approval_allowed",
    "created_by_user_id",
    "updated_by_user_id",
    "submitted_at",
    "approved_at",
    "published_at",
    "expired_at",
    "self_approved",
    "review_pending",
    "reviewed_by_user_id",
    "reviewed_at",
    "created_at",
    "updated_at",
    "content_version",
    "xml_url",
    "replaced_by_identifier",
    "cancellation_reason",
    "cancelled_by_identifier",
    "author_user_ids",
    "signed",
    "signing_failed",
}

OLDER = "0" * 64


async def _draft(
    session: AsyncSession, author: User, *, note: str | None = None
) -> CapAlertPublic:
    if await session.get(ApprovalPolicy, "cap") is None:
        session.add(ApprovalPolicy(key="cap", allow_self_approval=True))
        await session.commit()
    return await cap_service.create_alert(
        session=session,
        current_user=author,
        payload=CapAlertCreate.model_validate({**_VALID_PAYLOAD_DICT, "note": note}),
    )


async def _submit(
    session: AsyncSession, user: User, alert_id: uuid.UUID, version: str | None
) -> CapAlertPublic:
    return await cap_service.submit_alert(
        session=session,
        current_user=user,
        alert_id=alert_id,
        payload=CapAlertAction(expected_content_version=version),
    )


async def _approve(
    session: AsyncSession, user: User, alert_id: uuid.UUID, version: str | None
) -> CapAlertPublic:
    return await cap_service.approve_alert(
        session=session,
        current_user=user,
        alert_id=alert_id,
        payload=CapAlertAction(expected_content_version=version),
    )


async def _publish(
    session: AsyncSession, user: User, alert_id: uuid.UUID, version: str | None
) -> CapAlertPublic:
    alert, _ = await cap_service.publish_alert(
        session=session,
        current_user=user,
        alert_id=alert_id,
        payload=CapPublishAction(expected_content_version=version),
    )
    return alert


async def _emergency(
    session: AsyncSession, user: User, alert_id: uuid.UUID, version: str | None
) -> CapAlertPublic:
    alert, _ = await cap_service.emergency_publish_alert(
        session=session,
        current_user=user,
        alert_id=alert_id,
        payload=CapEmergencyPublish(
            reason="Flash flood in progress", expected_content_version=version
        ),
    )
    return alert


Step = Callable[[AsyncSession, User, uuid.UUID, str | None], Awaitable[CapAlertPublic]]

# Each step with the steps that come before it and the state it leaves behind.
STEPS: list[Any] = [
    pytest.param(_submit, [], CapLifecycleState.SUBMITTED, id="submit"),
    pytest.param(_approve, [_submit], CapLifecycleState.APPROVED, id="approve"),
    pytest.param(
        _publish, [_submit, _approve], CapLifecycleState.PUBLISHED, id="publish"
    ),
    pytest.param(_emergency, [], CapLifecycleState.PUBLISHED, id="emergency"),
    pytest.param(
        _emergency,
        [_submit, _approve],
        CapLifecycleState.PUBLISHED,
        id="emergency-approved",
    ),
]


async def _rows(session: AsyncSession, alert_id: uuid.UUID) -> tuple[int, int]:
    audits = await session.scalar(
        select(func.count())
        .select_from(CapAuditEvent)
        .where(CapAuditEvent.alert_id == alert_id)
    )
    snapshots = await session.scalar(
        select(func.count())
        .select_from(CapSnapshot)
        .where(CapSnapshot.alert_id == alert_id)
    )
    return audits or 0, snapshots or 0


def test_every_field_of_the_answer_is_content_or_says_nothing() -> None:
    """A new field needs a decision: does it change what the warning tells people?"""
    fields = set(CapAlertPublic.model_fields)
    assert not CONTENT_FIELDS & SAYS_NOTHING
    assert fields == CONTENT_FIELDS | SAYS_NOTHING


def test_the_public_never_sees_the_version() -> None:
    assert "content_version" not in CapAlertPublicView.model_fields


@pytest.mark.parametrize("before", [None, "", " "])
def test_a_client_may_leave_the_version_out(before: str | None) -> None:
    """Null and empty are accepted: an emergency publish never fails on this field."""
    assert CapEmergencyPublish.model_validate({"reason": "Flood"}) is not None
    body = {"reason": "Flood", "expected_content_version": before}
    assert CapEmergencyPublish.model_validate(body) is not None


@pytest.mark.parametrize(
    "change",
    [
        pytest.param({"note": "Also for the outer islands"}, id="note"),
        pytest.param({"headline": "Heavy rain warning, updated"}, id="headline"),
        pytest.param({"description": "More rain than forecast."}, id="description"),
        pytest.param({"instruction": "Stay indoors."}, id="instruction"),
        pytest.param({"severity": "Extreme"}, id="severity"),
        pytest.param({"expires": "2099-12-30T00:00:00+00:00"}, id="expires"),
        pytest.param({"areas": [{"area_desc": "Carriacou"}]}, id="area"),
    ],
)
async def test_an_edit_gives_another_version_and_the_old_text_the_old_one(
    db_async: AsyncSession, change: dict[str, Any]
) -> None:
    author = await make_user(db_async, superuser=True)
    draft = await _draft(db_async, author, note="First note")
    info = _VALID_PAYLOAD_DICT["info"][0]
    changed = change if "note" in change else {"info": [{**info, **change}]}

    edited = await cap_service.update_alert(
        session=db_async,
        current_user=author,
        alert_id=draft.id,
        payload=CapAlertUpdate.model_validate(changed),
    )
    assert edited.content_version != draft.content_version

    back = await cap_service.update_alert(
        session=db_async,
        current_user=author,
        alert_id=draft.id,
        payload=CapAlertUpdate.model_validate({"note": "First note", "info": [info]}),
    )
    assert back.content_version == draft.content_version


async def test_a_deleted_saved_area_or_another_state_is_not_an_edit(
    db_async: AsyncSession,
) -> None:
    author = await make_user(db_async, superuser=True)
    draft = await _draft(db_async, author)
    linked = draft.model_copy(deep=True)
    linked.info[0].areas[0].predefined_area_id = uuid.uuid4()
    linked.info[0].areas[0].id = uuid.uuid4()
    linked.info[0].id = uuid.uuid4()
    linked.lifecycle_state = CapLifecycleState.APPROVED
    assert content_version(linked) == draft.content_version


@pytest.mark.parametrize(("step", "earlier", "after"), STEPS)
async def test_an_older_version_is_refused_and_nothing_changes(
    db_async: AsyncSession,
    step: Step,
    earlier: list[Step],
    after: CapLifecycleState,
) -> None:
    author = await make_user(db_async, superuser=True)
    draft = await _draft(db_async, author)
    for previous in earlier:
        await previous(db_async, author, draft.id, None)
    before = await _rows(db_async, draft.id)
    row = await db_async.get(CapAlert, draft.id, populate_existing=True)
    assert row is not None
    state, changed_at = row.lifecycle_state, row.updated_at

    async with async_session_factory() as request:
        with pytest.raises(CapAlertChangedError) as refused:
            await step(request, author, draft.id, OLDER)

    assert refused.value.status_code == 409
    assert refused.value.extra["code"] == "CAP_ALERT_CHANGED"
    row = await db_async.get(CapAlert, draft.id, populate_existing=True)
    assert row is not None
    assert (row.lifecycle_state, row.updated_at) == (state, changed_at)
    assert row.lifecycle_state != after
    assert await _rows(db_async, draft.id) == before


@pytest.mark.parametrize("version", [None, ""])
@pytest.mark.parametrize(("step", "earlier", "after"), STEPS)
async def test_without_a_version_nothing_is_compared(
    db_async: AsyncSession,
    step: Step,
    earlier: list[Step],
    after: CapLifecycleState,
    version: str | None,
) -> None:
    author = await make_user(db_async, superuser=True)
    draft = await _draft(db_async, author)
    for previous in earlier:
        await previous(db_async, author, draft.id, None)
    done = await step(db_async, author, draft.id, version)
    assert done.lifecycle_state == after


async def test_one_version_holds_from_the_draft_to_the_publish(
    db_async: AsyncSession,
) -> None:
    """The desk reads once and sends the same version with all three steps."""
    author = await make_user(db_async, superuser=True)
    colleague = await make_user(db_async, superuser=True)
    draft = await _draft(db_async, author)
    version = draft.content_version
    assert version

    submitted = await _submit(db_async, author, draft.id, version)
    approved = await _approve(db_async, colleague, draft.id, version)
    published = await _publish(db_async, author, draft.id, version)

    assert submitted.content_version == approved.content_version == version
    assert published.lifecycle_state == CapLifecycleState.PUBLISHED


async def test_a_colleagues_approval_does_not_stop_an_emergency_publish(
    db_async: AsyncSession,
) -> None:
    author = await make_user(db_async, superuser=True)
    draft = await _draft(db_async, author)
    await _submit(db_async, author, draft.id, None)
    await _approve(db_async, await make_user(db_async, superuser=True), draft.id, None)
    published = await _emergency(db_async, author, draft.id, draft.content_version)
    assert published.lifecycle_state == CapLifecycleState.PUBLISHED


async def test_after_reading_the_new_text_the_emergency_publish_goes_out(
    db_async: AsyncSession,
) -> None:
    author = await make_user(db_async, superuser=True)
    draft = await _draft(db_async, author)
    async with async_session_factory() as other:
        await cap_service.update_alert(
            session=other,
            current_user=author,
            alert_id=draft.id,
            payload=CapAlertUpdate(note="Changed by a colleague"),
        )
    async with async_session_factory() as request:
        with pytest.raises(CapAlertChangedError):
            await _emergency(request, author, draft.id, draft.content_version)
    async with async_session_factory() as request:
        new = await cap_service.get_alert(
            session=request, current_user=author, alert_id=draft.id
        )
        published = await _emergency(request, author, draft.id, new.content_version)
    assert published.note == "Changed by a colleague"


async def test_text_that_the_session_read_earlier_does_not_count_as_saved(
    db_async: AsyncSession,
) -> None:
    """The comparison reads the rows again, also when this session holds old ones."""
    author = await make_user(db_async, superuser=True)
    draft = await _draft(db_async, author)
    info = {**_VALID_PAYLOAD_DICT["info"][0], "headline": "Another headline"}
    async with async_session_factory() as request:
        read = await cap_service.get_alert(
            session=request, current_user=author, alert_id=draft.id
        )
        await cap_service.update_alert(
            session=db_async,
            current_user=author,
            alert_id=draft.id,
            payload=CapAlertUpdate.model_validate({"info": [info]}),
        )
        with pytest.raises(CapAlertChangedError):
            await _emergency(request, author, draft.id, read.content_version)


async def test_an_edit_that_is_being_saved_is_seen_by_the_waiting_publish(
    db_async: AsyncSession,
) -> None:
    """The gap of #4753: the edit commits after the desk's read, before the publish."""
    author = await make_user(db_async, superuser=True)
    draft = await _draft(db_async, author)

    async def publish() -> None:
        async with async_session_factory() as request:
            await _emergency(request, author, draft.id, draft.content_version)

    # The editor's transaction holds the row lock, as update_alert does.
    row = await cap_service.get_alert_or_404(
        session=db_async, alert_id=draft.id, for_update=True
    )
    publisher = asyncio.create_task(publish())
    await wait_until_blocked()
    assert not publisher.done(), "the publish must wait for the row lock"
    row.note = "Saved while the publish waited"
    await db_async.commit()

    with pytest.raises(CapAlertChangedError):
        await asyncio.wait_for(publisher, timeout=10)
    stored = await db_async.get(CapAlert, draft.id, populate_existing=True)
    assert stored is not None
    assert stored.lifecycle_state == CapLifecycleState.DRAFT


async def test_a_false_warning_is_cancelled_and_expired_without_comparing(
    db_async: AsyncSession,
) -> None:
    """A published text cannot be edited, and a cancellation must never be held up."""
    assert "expected_content_version" not in CapWithdrawAction.model_fields
    author = await make_user(db_async, superuser=True)
    first = await _draft(db_async, author)
    await _emergency(db_async, author, first.id, None)
    cancelled = await cap_service.cancel_alert(
        session=db_async,
        current_user=author,
        alert_id=first.id,
        payload=CapAlertAction(note="False alarm", expected_content_version=OLDER),
    )
    assert cancelled.lifecycle_state == CapLifecycleState.CANCELLED
    second = await _draft(db_async, author)
    await _emergency(db_async, author, second.id, None)
    expired = await cap_service.expire_alert(
        session=db_async,
        current_user=author,
        alert_id=second.id,
        payload=CapAlertAction(expected_content_version=OLDER),
    )
    assert expired.lifecycle_state == CapLifecycleState.EXPIRED


async def test_the_answer_carries_the_code_and_a_sentence_for_the_forecaster(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    superuser_token_headers_async: dict[str, str],
) -> None:
    author = await make_user(db_async, superuser=True)
    draft = await _draft(db_async, author)
    base = f"/api/v1/cap/alerts/{draft.id}"
    read = await async_client.get(base, headers=superuser_token_headers_async)
    assert read.json()["content_version"] == draft.content_version

    refused = await async_client.post(
        f"{base}/emergency-publish",
        headers=superuser_token_headers_async,
        json={"reason": "Flood", "expected_content_version": OLDER},
    )
    assert refused.status_code == 409, refused.text
    assert refused.json() == {
        "code": "CAP_ALERT_CHANGED",
        "detail": "This warning was changed after you opened it. Read it again before "
        "you go on.",
    }

    done = await async_client.post(
        f"{base}/emergency-publish",
        headers=superuser_token_headers_async,
        json={
            "reason": "Flood",
            "expected_content_version": read.json()["content_version"],
        },
    )
    assert done.status_code == 200, done.text


async def test_two_edits_in_one_second_have_two_versions(
    db_async: AsyncSession,
) -> None:
    """``updated_at`` is sent in whole seconds, so it cannot tell these apart."""
    author = await make_user(db_async, superuser=True)
    draft = await _draft(db_async, author)
    versions = [draft.content_version]
    for note in ("First edit", "Second edit"):
        edited = await cap_service.update_alert(
            session=db_async,
            current_user=author,
            alert_id=draft.id,
            payload=CapAlertUpdate(note=note),
        )
        versions.append(edited.content_version)
    assert len(set(versions)) == 3
