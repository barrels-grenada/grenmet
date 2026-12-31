"""Account deletion ends mailing-list subscriptions and open invitations (#1629).

Owner decision, 29 Nov 2026: newsletter subscriptions and pending invitations
addressed to a deleted account are erased with it. A confirmed subscription keeps
only its keyed hash (the consent record); a pending one, an open organisation
invitation and an open superuser invitation are deleted. Accepted or revoked
invitations are membership history and stay.
"""

import hashlib
import uuid
from datetime import timedelta
from typing import Any

import httpx
import pytest
from sqlalchemy import String, cast, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit.models import AuditEntry
from src.auth import service
from src.auth.models import SuperuserInvitation
from src.organisations.models import Invitation
from src.subscriptions.models import ListSubscription, SubscriptionStatus
from src.utils.datetime import utc_now
from src.utils.email_hash import hash_email
from tests.factories import make_user
from tests.organisations.support import headers_for, make_org


def _address() -> str:
    return f"listed-{uuid.uuid4().hex[:12]}@example.com"


def _hash(text: str) -> str:
    return hashlib.sha256(text.encode()).hexdigest()


def _subscription(address: str, list_key: str, status: str) -> ListSubscription:
    now = utc_now()
    return ListSubscription(
        list_key=list_key,
        email=address,
        email_hash=hash_email(address),
        status=status,
        requested_at=now,
        confirmed_at=now if status == SubscriptionStatus.CONFIRMED.value else None,
    )


def _invitation(org_id: str, address: str, **ends: object) -> Invitation:
    ends.setdefault("expires_at", utc_now() + timedelta(days=7))
    return Invitation(
        id=f"inv_{uuid.uuid4().hex[:16]}",
        organisation_id=org_id,
        email=address,
        role="member",
        token_hash=_hash(uuid.uuid4().hex),
        **ends,
    )


async def test_deletion_erases_subscriptions_and_open_invitations(
    db_async: AsyncSession,
) -> None:
    address = _address()
    other = _address()
    user = await make_user(db_async, email=address)
    org = await make_org(db_async, f"Erase {uuid.uuid4().hex[:6]}")
    now = utc_now()
    db_async.add_all(
        [
            _subscription(address, "newsletter", SubscriptionStatus.CONFIRMED.value),
            _subscription(address, "cap-alerts", SubscriptionStatus.PENDING.value),
            _subscription(other, "newsletter", SubscriptionStatus.CONFIRMED.value),
            _invitation(org.id, address),
            _invitation(org.id, address, expires_at=now - timedelta(days=1)),
            _invitation(org.id, address, accepted_at=now),
            _invitation(org.id, address, revoked_at=now),
            _invitation(org.id, other),
            SuperuserInvitation(
                email=address,
                token_hash=_hash(uuid.uuid4().hex),
                reason="Test",
                expires_at=now + timedelta(days=2),
            ),
        ]
    )
    await db_async.commit()

    await service.delete_user(session=db_async, user=user)

    subs = (
        await db_async.scalars(
            select(ListSubscription).where(
                ListSubscription.email_hash == hash_email(address)
            )
        )
    ).all()
    # The pending row is gone; the confirmed one is unsubscribed with no address.
    assert [(row.list_key, row.status, row.email) for row in subs] == [
        ("newsletter", SubscriptionStatus.UNSUBSCRIBED.value, None)
    ]
    assert not (
        await db_async.scalar(
            select(func.count())
            .select_from(Invitation)
            .where(Invitation.email == address)
        )
    )
    kept = (
        await db_async.scalars(
            select(Invitation.accepted_at.is_not(None)).where(
                Invitation.email.like("deleted-%")
            )
        )
    ).all()
    # Only the accepted and the revoked invitation are left, under the placeholder.
    assert sorted(kept) == [False, True]
    assert (
        await db_async.scalar(
            select(func.count())
            .select_from(SuperuserInvitation)
            .where(SuperuserInvitation.email == address)
        )
        == 0
    )
    # Someone else's rows are untouched.
    assert await db_async.scalar(
        select(ListSubscription.status).where(
            ListSubscription.email_hash == hash_email(other)
        )
    ) == (SubscriptionStatus.CONFIRMED.value)
    assert await db_async.scalar(
        select(func.count()).select_from(Invitation).where(Invitation.email == other)
    )


async def test_erasing_invitations_writes_no_address_to_the_audit_log(
    db_async: AsyncSession,
) -> None:
    address = _address()
    user = await make_user(db_async, email=address)
    org = await make_org(db_async, f"Audit {uuid.uuid4().hex[:6]}")
    invitation = _invitation(org.id, address)
    db_async.add_all(
        [
            invitation,
            SuperuserInvitation(
                email=address,
                token_hash=_hash(uuid.uuid4().hex),
                reason="Test",
                expires_at=utc_now() + timedelta(days=2),
            ),
        ]
    )
    await db_async.commit()
    before = await db_async.scalar(
        select(func.count())
        .select_from(AuditEntry)
        .where(cast(AuditEntry.changes, String).contains(address))
    )

    await service.delete_user(session=db_async, user=user)

    after = await db_async.scalar(
        select(func.count())
        .select_from(AuditEntry)
        .where(cast(AuditEntry.changes, String).contains(address))
    )
    # The deletion adds no audit copy of the address (an ORM delete would snapshot it),
    # and the copy the invitation's creation wrote is redacted.
    assert before >= 1
    assert after == 0
    assert await db_async.get(Invitation, invitation.id) is None


async def test_legacy_rows_with_other_casing_are_erased_too(
    db_async: AsyncSession,
) -> None:
    """Rows written before the hash and normalisation existed still match."""
    address = _address()
    user = await make_user(db_async, email=address)
    org = await make_org(db_async, f"Legacy {uuid.uuid4().hex[:6]}")
    legacy = _subscription(f" {address.upper()} ", "newsletter", "confirmed")
    legacy.email_hash = None
    db_async.add_all([legacy, _invitation(org.id, address.upper())])
    await db_async.commit()
    legacy_id = legacy.id

    await service.delete_user(session=db_async, user=user)

    row = await db_async.get(ListSubscription, legacy_id)
    assert row is not None
    assert row.status == SubscriptionStatus.UNSUBSCRIBED.value
    assert row.email is None
    assert row.email_hash == hash_email(address)
    assert not await db_async.scalar(
        select(func.count())
        .select_from(Invitation)
        .where(func.lower(Invitation.email) == address)
    )


async def test_accepted_invitations_follow_who_accepted_them(
    db_async: AsyncSession,
) -> None:
    """A closed invitation belongs to the account that accepted it, whatever address it
    carries; one another account accepted is never touched, row or audit copy."""
    address = _address()
    user = await make_user(db_async, email=address)
    someone = await make_user(db_async, email=_address())
    org = await make_org(db_async, f"Owner {uuid.uuid4().hex[:6]}")
    now = utc_now()
    mine_address = _address()
    mine = _invitation(
        org.id, mine_address, accepted_at=now, accepted_by_user_id=user.id
    )
    theirs = _invitation(
        org.id, address, accepted_at=now, accepted_by_user_id=someone.id
    )
    legacy = _invitation(org.id, address, accepted_at=now)
    db_async.add_all([mine, theirs, legacy])
    await db_async.commit()
    ids = {"mine": mine.id, "theirs": theirs.id, "legacy": legacy.id}
    their_audit = (
        await db_async.scalars(
            select(AuditEntry.changes).where(AuditEntry.record_id == ids["theirs"])
        )
    ).all()
    assert their_audit

    await service.delete_user(session=db_async, user=user)
    db_async.expire_all()

    emails = {
        key: await db_async.scalar(select(Invitation.email).where(Invitation.id == i))
        for key, i in ids.items()
    }
    assert emails["mine"].startswith("deleted-")
    assert emails["legacy"].startswith("deleted-")
    assert emails["theirs"] == address
    after = (
        await db_async.scalars(
            select(AuditEntry.changes).where(AuditEntry.record_id == ids["theirs"])
        )
    ).all()
    assert after == their_audit
    mine_audit = (
        await db_async.scalars(
            select(cast(AuditEntry.changes, String)).where(
                AuditEntry.record_id == ids["mine"]
            )
        )
    ).all()
    assert mine_audit
    assert all(mine_address not in text for text in mine_audit)


async def test_an_address_with_escaped_characters_is_found_in_the_audit_trail(
    db_async: AsyncSession,
) -> None:
    """The audit trail stores JSON, which writes a non-ASCII letter as an escape; the
    address is compared decoded, so a text search would not find this one."""
    address = f"zoë-{uuid.uuid4().hex[:10]}@example.com"
    user = await make_user(db_async, email=address)
    org = await make_org(db_async, f"Escaped {uuid.uuid4().hex[:6]}")
    invitation = _invitation(org.id, address)
    db_async.add(invitation)
    await db_async.commit()
    invitation_id = invitation.id
    rows = (
        await db_async.scalars(
            select(AuditEntry).where(AuditEntry.record_id == invitation_id)
        )
    ).all()
    assert rows
    assert "\\u00eb" in str(
        await db_async.scalar(
            select(cast(AuditEntry.changes, String)).where(
                AuditEntry.record_id == invitation_id
            )
        )
    )

    await service.delete_user(session=db_async, user=user)
    db_async.expire_all()

    after = (
        await db_async.scalars(
            select(AuditEntry.changes).where(AuditEntry.record_id == invitation_id)
        )
    ).all()
    assert after
    assert all(address not in str(changes) for changes in after)
    assert all(
        change["new"] in (None, "[redacted]")
        for changes in after
        for change in changes
        if change["field"] == "email"
    )


async def test_an_invitation_sent_during_the_deletion_leaves_no_address(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """An organisation invites the address after the deletion has gone through the account's
    own audit rows. The invitation goes, its audit row loses the address, and its mail with
    the link is not sent."""
    from src.notifications.models import OutboundEmail
    from src.organisations.models import MembershipRole
    from src.outbox import Outbox
    from src.subscriptions import service as subscriptions

    address = _address()
    user = await make_user(db_async, email=address)
    user_id = user.id
    owner = await make_user(db_async)
    org = await make_org(
        db_async,
        f"Late {uuid.uuid4().hex[:6]}",
        members=((owner, MembershipRole.OWNER),),
    )
    org_id = org.id
    sent: list[str] = []
    unsubscribe = subscriptions.erase_for_deleted_account

    async def invited_meanwhile(
        session: AsyncSession, *, email: str, **choices: Any
    ) -> object:
        invited = await async_client.post(
            f"/api/v1/organisations/{org_id}/invitations",
            json={"email": address, "role": "member"},
            headers=headers_for(owner, org_id),
        )
        assert invited.status_code == 201, invited.text
        sent.append(invited.json()["id"])
        return await unsubscribe(session, email=email, **choices)

    monkeypatch.setattr(subscriptions, "erase_for_deleted_account", invited_meanwhile)

    await service.delete_user(session=db_async, user=user)

    assert await db_async.get(Invitation, sent[0]) is None
    trail = await db_async.scalars(
        select(AuditEntry.changes).where(AuditEntry.record_id == sent[0])
    )
    [created] = trail.all()
    assert address not in str(created)
    assert "[redacted]" in str(created)
    mails = (await db_async.execute(select(OutboundEmail))).scalars().all()
    assert [
        m for m in mails if m.to_email == address or "acceptLink" in str(m.props)
    ] == []
    queued = await db_async.execute(select(Outbox.dedupe_key, Outbox.payload))
    # Only the one last notice to the person themself.
    assert [key for key, payload in queued if address in str(payload)] == [
        f"account-deleted:{user_id}"
    ]
