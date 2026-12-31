"""Self-approval policy and the follow-up review (ADR-0023 amendment, 2026-12-20).

The author may approve their own warning only while the ``cap`` approval policy
allows it. Publishing is not delayed; the warning is recorded as self-approved with
its review pending, and someone other than the author marks it reviewed.
"""

from types import SimpleNamespace
from typing import cast

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from src.baseline.models import ApprovalPolicy
from src.cap import approval_source
from src.cap.exceptions import CapStateError, SelfApprovalRefusedError
from src.cap.models import CapAlert, CapAuditEvent, CapLifecycleState
from src.cap.schemas import (
    CapAlertAction,
    CapAlertCreate,
    CapAlertUpdate,
    CapPublishAction,
    CapReviewRecord,
)
from src.cap.service import (
    approve_alert,
    create_alert,
    get_alert,
    list_alerts,
    publish_alert,
    record_review,
    submit_alert,
    update_alert,
)
from src.exceptions import AppException
from src.organisations.dependencies import OrgContext
from tests.cap import test_cap_state_machine as machine
from tests.factories import assign_role, make_role_with_permission, make_user

pytestmark = pytest.mark.asyncio


async def _policy(session: AsyncSession, *, allow: bool) -> None:
    policy = await session.get(ApprovalPolicy, "cap")
    if policy is None:
        session.add(ApprovalPolicy(key="cap", allow_self_approval=allow))
    else:
        policy.allow_self_approval = allow
    await session.commit()


async def _staff(session: AsyncSession, *keys: str) -> User:
    user = await make_user(session)
    role, _ = await make_role_with_permission(session, *keys)
    await assign_role(session, user=user, role=role)
    return user


async def _submitted_by(session: AsyncSession, author: User) -> CapAlert:
    alert = await create_alert(
        session=session,
        current_user=author,
        payload=CapAlertCreate.model_validate(machine._VALID_PAYLOAD_DICT),
    )
    await submit_alert(
        session=session,
        current_user=author,
        alert_id=alert.id,
        payload=CapAlertAction(),
    )
    row = await session.get(CapAlert, alert.id)
    assert row is not None
    return row


async def test_author_self_approves_when_policy_allows(db_async: AsyncSession) -> None:
    await _policy(db_async, allow=True)
    author = await make_user(db_async, superuser=True)
    alert = await _submitted_by(db_async, author)

    approved = await approve_alert(
        session=db_async,
        current_user=author,
        alert_id=alert.id,
        payload=CapAlertAction(),
    )

    assert approved.lifecycle_state == CapLifecycleState.APPROVED
    assert approved.self_approved is True
    assert approved.review_pending is True
    assert approved.reviewed_at is None
    assert approved.reviewed_by_user_id is None


async def test_author_self_approval_refused_when_policy_forbids(
    db_async: AsyncSession,
) -> None:
    await _policy(db_async, allow=False)
    author = await make_user(db_async, superuser=True)
    alert = await _submitted_by(db_async, author)

    with pytest.raises(SelfApprovalRefusedError) as refused:
        await approve_alert(
            session=db_async,
            current_user=author,
            alert_id=alert.id,
            payload=CapAlertAction(),
        )

    assert refused.value.status_code == 403
    assert refused.value.extra["code"] == "CAP_SELF_APPROVAL_NOT_ALLOWED"
    await db_async.refresh(alert)
    assert alert.lifecycle_state == CapLifecycleState.SUBMITTED
    assert alert.self_approved is False


async def test_another_approver_is_not_self_approval(db_async: AsyncSession) -> None:
    await _policy(db_async, allow=False)
    author = await make_user(db_async, superuser=True)
    approver = await _staff(db_async, "cap.alert.approve")
    alert = await _submitted_by(db_async, author)

    approved = await approve_alert(
        session=db_async,
        current_user=approver,
        alert_id=alert.id,
        payload=CapAlertAction(),
    )

    assert approved.lifecycle_state == CapLifecycleState.APPROVED
    assert approved.self_approved is False
    assert approved.review_pending is False


async def test_self_approved_warning_publishes_at_once_then_reviewer_marks_it(
    db_async: AsyncSession,
) -> None:
    await _policy(db_async, allow=True)
    author = await make_user(db_async, superuser=True)
    reviewer = await _staff(db_async, "cap.alert.review", "cap.alert.read")
    alert = await _submitted_by(db_async, author)
    await approve_alert(
        session=db_async,
        current_user=author,
        alert_id=alert.id,
        payload=CapAlertAction(),
    )

    published, _snapshot = await publish_alert(
        session=db_async,
        current_user=author,
        alert_id=alert.id,
        payload=CapPublishAction(),
    )
    assert published.lifecycle_state == CapLifecycleState.PUBLISHED
    assert published.review_pending is True

    pending, total = await list_alerts(
        session=db_async, current_user=author, review_pending=True
    )
    assert alert.id in {item.id for item in pending}
    assert total >= 1

    reviewed = await record_review(
        session=db_async,
        current_user=reviewer,
        alert_id=alert.id,
        payload=CapReviewRecord(outcome="reviewed", note="Checked after issue"),
    )

    assert reviewed.lifecycle_state == CapLifecycleState.PUBLISHED
    assert reviewed.self_approved is True
    assert reviewed.review_pending is False
    assert reviewed.reviewed_by_user_id == reviewer.id
    assert reviewed.reviewed_at is not None
    audit = (
        (
            await db_async.execute(
                select(CapAuditEvent).where(
                    CapAuditEvent.alert_id == alert.id,
                    CapAuditEvent.action == "reviewed",
                )
            )
        )
        .scalars()
        .all()
    )
    assert [event.actor_user_id for event in audit] == [reviewer.id]
    pending_after, _ = await list_alerts(
        session=db_async, current_user=author, review_pending=True
    )
    assert alert.id not in {item.id for item in pending_after}


async def test_author_cannot_review_their_own_warning(db_async: AsyncSession) -> None:
    await _policy(db_async, allow=True)
    author = await make_user(db_async, superuser=True)
    alert = await _submitted_by(db_async, author)
    await approve_alert(
        session=db_async,
        current_user=author,
        alert_id=alert.id,
        payload=CapAlertAction(),
    )

    with pytest.raises(AppException) as refused:
        await record_review(
            session=db_async,
            current_user=author,
            alert_id=alert.id,
            payload=CapReviewRecord(outcome="reviewed"),
        )

    assert refused.value.status_code == 403
    await db_async.refresh(alert)
    assert alert.reviewed_at is None
    assert alert.reviewed_by_user_id is None


async def test_review_needs_the_review_permission(db_async: AsyncSession) -> None:
    await _policy(db_async, allow=True)
    author = await make_user(db_async, superuser=True)
    approver_only = await _staff(db_async, "cap.alert.approve")
    alert = await _submitted_by(db_async, author)
    await approve_alert(
        session=db_async,
        current_user=author,
        alert_id=alert.id,
        payload=CapAlertAction(),
    )

    with pytest.raises(AppException) as refused:
        await record_review(
            session=db_async,
            current_user=approver_only,
            alert_id=alert.id,
            payload=CapReviewRecord(outcome="reviewed"),
        )

    assert refused.value.status_code == 403
    await db_async.refresh(alert)
    assert alert.reviewed_at is None


async def test_approving_needs_the_approve_permission_even_for_the_author(
    db_async: AsyncSession,
) -> None:
    await _policy(db_async, allow=True)
    author = await _staff(db_async, "cap.alert.submit", "cap.alert.create")
    alert = await _submitted_by(db_async, author)

    with pytest.raises(AppException) as refused:
        await approve_alert(
            session=db_async,
            current_user=author,
            alert_id=alert.id,
            payload=CapAlertAction(),
        )

    assert refused.value.status_code == 403
    assert not isinstance(refused.value, SelfApprovalRefusedError)


async def test_reviewing_a_warning_nobody_self_approved_stays_state_limited(
    db_async: AsyncSession,
) -> None:
    """An ordinary draft still cannot be reviewed; only self-approved ones outlive approval."""
    await _policy(db_async, allow=True)
    author = await make_user(db_async, superuser=True)
    reviewer = await _staff(db_async, "cap.alert.review")
    alert = await create_alert(
        session=db_async,
        current_user=author,
        payload=CapAlertCreate.model_validate(machine._VALID_PAYLOAD_DICT),
    )

    with pytest.raises(CapStateError):
        await record_review(
            session=db_async,
            current_user=reviewer,
            alert_id=alert.id,
            payload=CapReviewRecord(outcome="reviewed"),
        )


async def test_editing_after_self_approval_clears_the_record(
    db_async: AsyncSession,
) -> None:
    await _policy(db_async, allow=True)
    author = await make_user(db_async, superuser=True)
    alert = await _submitted_by(db_async, author)
    await approve_alert(
        session=db_async,
        current_user=author,
        alert_id=alert.id,
        payload=CapAlertAction(),
    )
    await db_async.refresh(alert)
    assert alert.self_approved is True

    await update_alert(
        session=db_async,
        current_user=author,
        alert_id=alert.id,
        payload=CapAlertUpdate(note="Reworded"),
    )
    await db_async.refresh(alert)

    assert alert.lifecycle_state == CapLifecycleState.DRAFT
    assert alert.self_approved is False
    assert alert.reviewed_at is None


async def _edited_by(session: AsyncSession, author: User, editor: User) -> CapAlert:
    """A warning the author drafted, the editor reworded, and the editor submitted."""
    alert = await create_alert(
        session=session,
        current_user=author,
        payload=CapAlertCreate.model_validate(machine._VALID_PAYLOAD_DICT),
    )
    await update_alert(
        session=session,
        current_user=editor,
        alert_id=alert.id,
        payload=CapAlertUpdate(note="Reworded by the editor"),
    )
    await submit_alert(
        session=session,
        current_user=editor,
        alert_id=alert.id,
        payload=CapAlertAction(),
    )
    row = await session.get(CapAlert, alert.id)
    assert row is not None
    return row


async def test_an_editor_approving_their_own_edit_is_a_self_approval(
    db_async: AsyncSession,
) -> None:
    await _policy(db_async, allow=True)
    author = await make_user(db_async, superuser=True)
    editor = await _staff(
        db_async, "cap.alert.edit", "cap.alert.submit", "cap.alert.approve"
    )
    alert = await _edited_by(db_async, author, editor)

    approved = await approve_alert(
        session=db_async,
        current_user=editor,
        alert_id=alert.id,
        payload=CapAlertAction(),
    )

    assert approved.self_approved is True
    assert approved.review_pending is True


async def test_an_editor_is_refused_when_the_policy_is_off(
    db_async: AsyncSession,
) -> None:
    await _policy(db_async, allow=False)
    author = await make_user(db_async, superuser=True)
    editor = await _staff(
        db_async, "cap.alert.edit", "cap.alert.submit", "cap.alert.approve"
    )
    alert = await _edited_by(db_async, author, editor)

    with pytest.raises(SelfApprovalRefusedError):
        await approve_alert(
            session=db_async,
            current_user=editor,
            alert_id=alert.id,
            payload=CapAlertAction(),
        )
    await db_async.refresh(alert)
    assert alert.lifecycle_state == CapLifecycleState.SUBMITTED
    assert alert.self_approved is False


async def test_an_editor_cannot_review_the_warning_they_edited(
    db_async: AsyncSession,
) -> None:
    await _policy(db_async, allow=True)
    author = await make_user(db_async, superuser=True)
    editor = await _staff(
        db_async,
        "cap.alert.edit",
        "cap.alert.submit",
        "cap.alert.approve",
        "cap.alert.review",
    )
    alert = await _edited_by(db_async, author, editor)
    await approve_alert(
        session=db_async,
        current_user=author,
        alert_id=alert.id,
        payload=CapAlertAction(),
    )

    with pytest.raises(AppException) as refused:
        await record_review(
            session=db_async,
            current_user=editor,
            alert_id=alert.id,
            payload=CapReviewRecord(outcome="reviewed"),
        )

    assert refused.value.status_code == 403
    await db_async.refresh(alert)
    assert alert.reviewed_at is None


async def test_a_refused_approval_changes_nothing_on_the_alert(
    db_async: AsyncSession,
) -> None:
    """The self-approval record is written only after the state check passes."""
    await _policy(db_async, allow=True)
    author = await make_user(db_async, superuser=True)
    alert = await create_alert(
        session=db_async,
        current_user=author,
        payload=CapAlertCreate.model_validate(machine._VALID_PAYLOAD_DICT),
    )

    with pytest.raises(CapStateError):
        await approve_alert(
            session=db_async,
            current_user=author,
            alert_id=alert.id,
            payload=CapAlertAction(),
        )
    row = await db_async.get(CapAlert, alert.id)
    assert row is not None
    await db_async.refresh(row)
    assert row.self_approved is False


async def test_the_approvals_inbox_and_detail_read_treat_an_editor_as_an_author(
    db_async: AsyncSession,
) -> None:
    await _policy(db_async, allow=True)
    author = await make_user(db_async, superuser=True)
    editor = await _staff(
        db_async,
        "cap.alert.edit",
        "cap.alert.submit",
        "cap.alert.approve",
        "cap.alert.read",
    )
    other = await _staff(db_async, "cap.alert.approve", "cap.alert.read")
    alert = await _edited_by(db_async, author, editor)

    for user, expected in ((editor, []), (author, []), (other, [str(alert.id)])):
        inbox = await approval_source.pending(
            db_async, cast(OrgContext, SimpleNamespace(user=user)), 20
        )
        assert [item.id for item in inbox] == expected

    detail = await get_alert(session=db_async, current_user=editor, alert_id=alert.id)
    assert set(detail.author_user_ids) == {author.id, editor.id}


@pytest.mark.parametrize("allow", [True, False])
async def test_the_detail_read_says_whether_authors_may_approve_their_own(
    db_async: AsyncSession, allow: bool
) -> None:
    await _policy(db_async, allow=allow)
    author = await make_user(db_async, superuser=True)
    alert = await _submitted_by(db_async, author)

    detail = await get_alert(session=db_async, current_user=author, alert_id=alert.id)

    assert detail.self_approval_allowed is allow


async def test_the_detail_read_follows_the_policy_of_today_not_of_the_submit(
    db_async: AsyncSession,
) -> None:
    """The row keeps the policy at submit; approving reads today's, so this does too."""
    await _policy(db_async, allow=True)
    author = await make_user(db_async, superuser=True)
    alert = await _submitted_by(db_async, author)
    await _policy(db_async, allow=False)

    detail = await get_alert(session=db_async, current_user=author, alert_id=alert.id)

    assert detail.self_approval_allowed is False


async def test_the_detail_read_refuses_self_approval_without_a_policy(
    db_async: AsyncSession,
) -> None:
    await _policy(db_async, allow=True)
    author = await make_user(db_async, superuser=True)
    alert = await _submitted_by(db_async, author)
    await db_async.delete(await db_async.get_one(ApprovalPolicy, "cap"))
    await db_async.commit()

    detail = await get_alert(session=db_async, current_user=author, alert_id=alert.id)

    assert detail.self_approval_allowed is False


async def test_submit_approve_publish_in_a_row_leave_three_audit_entries(
    db_async: AsyncSession,
) -> None:
    """What the desk's "Approve and publish" does: three calls, three records."""
    await _policy(db_async, allow=True)
    author = await make_user(db_async, superuser=True)
    alert = await _submitted_by(db_async, author)
    await approve_alert(
        session=db_async,
        current_user=author,
        alert_id=alert.id,
        payload=CapAlertAction(),
    )
    published, _ = await publish_alert(
        session=db_async,
        current_user=author,
        alert_id=alert.id,
        payload=CapPublishAction(),
    )

    actions = await db_async.scalars(
        select(CapAuditEvent.action)
        .where(
            CapAuditEvent.alert_id == alert.id,
            CapAuditEvent.action.in_({"submit", "approve", "publish"}),
        )
        .order_by(CapAuditEvent.created_at)
    )
    assert list(actions) == ["submit", "approve", "publish"]
    assert published.self_approved is True
    assert published.review_pending is True
